import { PDFDocument, PDFFont, rgb, StandardFonts } from "pdf-lib";
import { config, folderPath, META_FOLDER } from "./config";
import { emailEnabled, sendMail, staffReplyTo } from "./email";
import { safeName } from "./lease";
import { newId, sealLink } from "./links";
import { ansi, etTime } from "./pdfsign";
import { Storage } from "./storage/types";

// ---------------------------------------------------------------------------
// Upload rules for tenant applications (PDF, Word, images only)
// ---------------------------------------------------------------------------
export const UPLOAD_LIMITS = {
  maxFiles: 10,
  maxFileMb: 15,
  maxTotalMb: 50,
  maxSubmissions: 5,
  /** Open (reusable) links: most submissions accepted from one internet address per day. */
  openPerIpPerDay: 3,
  accept: ".pdf,.doc,.docx,.jpg,.jpeg,.png,.heic,.heif",
};

/** Checks the file's first bytes, not just its name. */
export function fileKind(name: string, data: Uint8Array): "pdf" | "doc" | "docx" | "jpg" | "png" | "heic" | null {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const b = data;
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  if (ext === "pdf" && starts(0x25, 0x50, 0x44, 0x46)) return "pdf";
  if (ext === "docx" && starts(0x50, 0x4b, 0x03, 0x04)) return "docx";
  if (ext === "doc" && starts(0xd0, 0xcf, 0x11, 0xe0)) return "doc";
  if ((ext === "jpg" || ext === "jpeg") && starts(0xff, 0xd8, 0xff)) return "jpg";
  if (ext === "png" && starts(0x89, 0x50, 0x4e, 0x47)) return "png";
  if ((ext === "heic" || ext === "heif") && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "heic";
  return null;
}

// ---------------------------------------------------------------------------
// Link records
// ---------------------------------------------------------------------------
export interface Submission {
  at: string;
  folder: string;
  files: string[];
  businessName: string;
  ip: string;
  values: Record<string, string>;
  signedName: string;
  /** Owners/guarantors who signed the personal credit authorization (no SSN or date of birth stored here). */
  people?: { name: string; role: string; homeAddress: string; ssnLast4: string; signature: string }[];
  /** Confidential PDF with full SSNs and dates of birth (in the hidden _lease-app-data folder). */
  creditAuthPath?: string;
}
export interface AppLink {
  id: string;
  createdAt: string;
  createdBy: { name: string; email: string };
  suite: string;
  streetNumber: string;
  prospect: string;
  prospectEmail: string;
  /** "" = never expires (open links only). */
  expiresAt: string;
  /** Reusable link a broker can forward to any prospect: no submission cap, optional expiry. */
  open?: boolean;
  /** Extra people alerted on every submission (e.g. the leasing broker). */
  notify?: string[];
  status: "active" | "revoked";
  submissions: Submission[];
}

const dir = () => `${folderPath("pendingDeals")}/${META_FOLDER}/application-links`;
const recPath = (id: string) => `${dir()}/${id}.json`;

export async function saveLink(storage: Storage, rec: AppLink) {
  await storage.ensureFolder(dir());
  await storage.upload(recPath(rec.id), Buffer.from(JSON.stringify(rec, null, 2)));
}

export async function loadLink(storage: Storage, id: string): Promise<AppLink | null> {
  if (!/^A[A-Za-z0-9_-]+$/.test(id)) return null;
  try {
    return JSON.parse((await storage.download(recPath(id))).toString("utf8"));
  } catch {
    return null;
  }
}

export async function listLinks(storage: Storage): Promise<AppLink[]> {
  let files;
  try {
    files = (await storage.list(dir())).files.filter((f) => f.name.endsWith(".json"));
  } catch {
    return [];
  }
  const out: AppLink[] = [];
  for (const f of files) {
    try {
      out.push(JSON.parse((await storage.download(f.path)).toString("utf8")));
    } catch {}
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createLink(
  storage: Storage,
  input: { suite: string; streetNumber: string; prospect: string; prospectEmail: string; days: number; open?: boolean; notify?: string[] },
  createdBy: { name: string; email: string },
  egnyteToken: string,
) {
  const open = !!input.open;
  // Open links may run with no expiry (days = 0) or up to a year; private links 1-60 days.
  const days = open ? Math.min(Math.max(Math.round(input.days || 0), 0), 365) : Math.min(Math.max(Math.round(input.days || 14), 1), 60);
  const rec: AppLink = {
    id: newId("A"),
    createdAt: new Date().toISOString(),
    createdBy,
    suite: input.suite.trim(),
    streetNumber: input.streetNumber.trim(),
    prospect: input.prospect.trim(),
    prospectEmail: input.prospectEmail.trim(),
    expiresAt: days ? new Date(Date.now() + days * 86_400_000).toISOString() : "",
    open,
    notify: (input.notify || []).map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)),
    status: "active",
    submissions: [],
  };
  await saveLink(storage, rec);
  const url = await linkUrl(rec, egnyteToken, days);
  let emailed = false;
  if (rec.prospectEmail && emailEnabled()) {
    const until = rec.expiresAt
      ? `It works until ${new Date(rec.expiresAt).toLocaleDateString("en-US", { timeZone: "America/New_York", dateStyle: "long" })}. `
      : "";
    await sendMail({
      to: [rec.prospectEmail],
      replyTo: staffReplyTo(createdBy.email),
      ...(rec.open
        ? {
            subject: "Your reusable tenant application link – Roger B. Chaffee Memorial Blvd. SE",
            text:
              `Hello${rec.prospect ? ` ${rec.prospect}` : ""},\n\n` +
              `Here is the online tenant application link for the Roger B. Chaffee Memorial Blvd. SE buildings. You can forward it to any prospective tenant, ` +
              `as many times as you like:\n\n${url}\n\n` +
              `Each prospect fills in the form and uploads their documents (PDF, Word or photos). Everything is filed automatically, and you'll get an email for every submission. ` +
              `${until}\n\n${createdBy.name}`,
          }
        : {
            subject: `Tenant application${rec.suite ? ` – Suite ${rec.suite}` : ""}, Roger B. Chaffee Memorial Blvd. SE`,
            text:
              `Hello${rec.prospect ? ` ${rec.prospect}` : ""},\n\n` +
              `Thank you for your interest${rec.suite ? ` in Suite ${rec.suite}` : ""}. Please complete our tenant application and upload any supporting documents here:\n\n${url}\n\n` +
              `This private link expires on ${new Date(rec.expiresAt).toLocaleDateString("en-US", { timeZone: "America/New_York", dateStyle: "long" })}. ` +
              `You can upload PDF, Word and image files.\n\nQuestions? Reply to this email.\n\n${createdBy.name}`,
          }),
    });
    emailed = true;
  }
  return { rec, url, emailed };
}

export async function linkUrl(rec: AppLink, egnyteToken: string, days?: number) {
  // A link with no expiry still carries a (10-year) token lifetime.
  const left = !rec.expiresAt ? 3650 : days || Math.max(1, Math.ceil((new Date(rec.expiresAt).getTime() - Date.now()) / 86_400_000));
  return `${config.appUrl}/apply/${await sealLink({ k: "apply", id: rec.id, t: egnyteToken }, left)}`;
}

export function linkOpen(rec: AppLink, ip?: string): string | null {
  if (rec.status === "revoked") return "This application link has been turned off. Please contact the leasing broker.";
  if (rec.expiresAt && Date.now() > new Date(rec.expiresAt).getTime()) return "This application link has expired. Please contact the leasing broker for a new one.";
  if (!rec.open && rec.submissions.length >= UPLOAD_LIMITS.maxSubmissions) return "This link has reached its limit of submissions. Please contact the leasing broker.";
  if (rec.open && ip) {
    const today = rec.submissions.filter((s) => s.ip === ip && Date.now() - new Date(s.at).getTime() < 86_400_000).length;
    if (today >= UPLOAD_LIMITS.openPerIpPerDay) return "We've received several applications from this connection today. Please try again tomorrow or contact the leasing broker.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// The application form
// ---------------------------------------------------------------------------
export const APP_FIELDS: { section: string; fields: { key: string; label: string; required?: boolean; type?: "text" | "email" | "tel" | "date" | "number" | "textarea" | "select" | "yesno"; options?: string[]; hint?: string }[] }[] = [
  {
    section: "Business",
    fields: [
      { key: "businessName", label: "Legal name of business (or your full name if an individual)", required: true },
      { key: "dba", label: "Doing business as (if different)" },
      { key: "entityType", label: "Type of entity", required: true, type: "select", options: ["LLC", "Corporation", "Partnership", "Sole proprietor / individual", "Other"] },
      { key: "stateOfFormation", label: "State where formed" },
      { key: "yearsInBusiness", label: "Years in business", type: "number" },
      { key: "businessType", label: "Type of business / how you will use the space", required: true, type: "textarea" },
      { key: "employees", label: "Number of employees at this location", type: "number" },
      { key: "website", label: "Website" },
    ],
  },
  {
    section: "Contact and signer",
    fields: [
      { key: "contactName", label: "Name of person who will sign the lease", required: true },
      { key: "contactTitle", label: "Title", required: true },
      { key: "email", label: "Email", required: true, type: "email" },
      { key: "phone", label: "Phone", required: true, type: "tel" },
      { key: "noticeAddress", label: "Mailing address for notices", required: true, type: "textarea" },
    ],
  },
  {
    section: "Space and timing",
    fields: [
      { key: "suite", label: "Suite you are applying for" },
      { key: "moveIn", label: "Desired move-in date", type: "date" },
      { key: "termMonths", label: "Desired lease term (months)", type: "number" },
      { key: "vehicles", label: "Trucks, trailers or vehicles to be parked or loaded", type: "textarea" },
      { key: "hazmat", label: "Will you store or use any hazardous materials?", type: "yesno" },
      { key: "hazmatDetail", label: "If yes, describe", type: "textarea" },
    ],
  },
  {
    section: "References",
    fields: [
      { key: "currentLandlord", label: "Current landlord (name and phone)" },
      { key: "bankReference", label: "Bank (name, contact and phone)" },
    ],
  },
];

export const CERTIFY_TEXT =
  "I certify that the information in this application is true and complete. I authorize Landlord and its agents to verify it, " +
  "including by contacting the references listed and obtaining business credit reports. I understand that this application " +
  "does not create a lease, and that no lease exists until one is signed by both Landlord and Tenant.";

// ---------------------------------------------------------------------------
// Owners and personal guarantors: personal credit authorization
// ---------------------------------------------------------------------------
export const CREDIT_AUTH_TEXT =
  "I authorize Bluewater Corporate Center, LLC and its agents to obtain my personal consumer credit report and verify the " +
  "information provided, in connection with this application and any lease or guaranty.";
export const MAX_PEOPLE = 4;
export const PERSON_ROLES = ["Owner", "Personal guarantor", "Owner and personal guarantor"];

export interface Person {
  name: string;
  role: string;
  dob: string; // YYYY-MM-DD
  homeAddress: string;
  ssn: string; // 9 digits
  signature: string;
}

export const ssnLast4 = (ssn: string) => ssn.replace(/\D/g, "").slice(-4);
export const maskSsn = (ssn: string) => `XXX-XX-${ssnLast4(ssn)}`;
const fmtSsn = (d: string) => `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Reads p0_name, p0_role, p0_dob, p0_address, p0_ssn, p0_auth, p0_signature ... from the form. Throws a message for the applicant. */
export function parsePeople(get: (k: string) => string): { people: Person[]; error?: string } {
  const people: Person[] = [];
  for (let i = 0; i < MAX_PEOPLE; i++) {
    const v = (k: string) => (get(`p${i}_${k}`) || "").trim();
    const any = ["name", "role", "dob", "address", "ssn", "signature"].some((k) => v(k));
    if (!any) continue;
    const n = people.length + 1;
    const name = v("name").slice(0, 120);
    const label = name || `person ${n}`;
    if (!name) return { people, error: `Owner / guarantor ${n}: please enter the full legal name.` };
    const role = v("role");
    if (!PERSON_ROLES.includes(role)) return { people, error: `${label}: please choose a role.` };
    const dob = v("dob");
    const d = new Date(`${dob}T12:00:00Z`);
    const age = (Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || isNaN(d.getTime()) || age < 18 || age > 110)
      return { people, error: `${label}: please enter a valid date of birth.` };
    const homeAddress = v("address").slice(0, 300);
    if (!homeAddress) return { people, error: `${label}: please enter a home address.` };
    const ssn = v("ssn").replace(/\D/g, "");
    if (ssn.length !== 9 || /^0{9}$/.test(ssn) || ssn.startsWith("000") || ssn.startsWith("666") || ssn.startsWith("9"))
      return { people, error: `${label}: please enter a valid 9-digit Social Security number.` };
    if (v("auth") !== "1") return { people, error: `${label}: please check the personal credit authorization box.` };
    const signature = v("signature").slice(0, 120);
    if (normName(signature) !== normName(name))
      return { people, error: `${label}: to sign the authorization, type the full legal name exactly as entered above.` };
    people.push({ name, role, dob, homeAddress, ssn, signature });
  }
  if (!people.length) return { people, error: "Please add at least one owner or personal guarantor and sign the personal credit authorization." };
  return { people };
}

/** Confidential PDF: full SSNs and dates of birth with each signed authorization. Saved only in the hidden data folder. */
export async function creditAuthPdf(people: Person[], meta: { business: string; suite: string; submittedAt: string; ip: string }) {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 54;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const write = (t: string, size = 10, font = helv) => {
    const words = ansi(t).split(" ");
    let line = "";
    const flush = () => {
      if (y < M + size) {
        page = doc.addPage([W, H]);
        y = H - M;
      }
      page.drawText(line, { x: M, y: y - size, size, font, color: rgb(0.1, 0.1, 0.12) });
      y -= size + 4;
      line = "";
    };
    for (const w of words) {
      const c = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(c, size) > W - 2 * M && line) {
        flush();
        line = w;
      } else line = c;
    }
    flush();
  };
  write("CONFIDENTIAL - Personal Credit Authorization", 16, bold);
  write("Contains Social Security numbers. Do not email, print or share. Use only to obtain the credit report.", 9, bold);
  write(`Applicant: ${meta.business}${meta.suite ? ` - Suite ${meta.suite}` : ""}`, 10);
  write(`Signed electronically ${etTime(meta.submittedAt)} from IP ${meta.ip}`, 9);
  y -= 8;
  people.forEach((p, i) => {
    write(`PERSON ${i + 1}: ${p.name}`, 11, bold);
    write(`Role: ${p.role}`);
    write(`Date of birth: ${p.dob}`);
    write(`Social Security number: ${fmtSsn(p.ssn)}`);
    write(`Home address: ${p.homeAddress.replace(/\s*\n\s*/g, ", ")}`);
    write(`Authorization: "${CREDIT_AUTH_TEXT}"`, 9);
    write(`Signed electronically by: ${p.signature}`, 10, bold);
    y -= 8;
  });
  return Buffer.from(await doc.save());
}

/** Readable PDF of the answers, saved next to the uploads (and readable by the app's AI extraction). */
export async function applicationPdf(
  values: Record<string, string>,
  meta: { suite: string; submittedAt: string; ip: string; signedName: string; files: string[]; people?: Person[] },
) {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 54;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const wrap = (t: string, font: PDFFont, size: number, width: number) => {
    const out: string[] = [];
    for (const para of ansi(t).split("\n")) {
      let line = "";
      for (const w of para.split(" ")) {
        const c = line ? `${line} ${w}` : w;
        if (font.widthOfTextAtSize(c, size) > width && line) {
          out.push(line);
          line = w;
        } else line = c;
      }
      out.push(line);
    }
    return out;
  };
  const write = (t: string, size = 10, font = helv, x = M, width = W - 2 * M) => {
    for (const l of wrap(t, font, size, width)) {
      if (y < M + size) {
        page = doc.addPage([W, H]);
        y = H - M;
      }
      page.drawText(l, { x, y: y - size, size, font, color: rgb(0.1, 0.1, 0.12) });
      y -= size + 4;
    }
  };
  write("Tenant Application", 18, bold);
  write(`Bluewater Corporate Center, LLC · Roger B. Chaffee Memorial Blvd. SE, Wyoming, MI${meta.suite ? ` · Suite ${meta.suite}` : ""}`, 9);
  write(`Submitted ${etTime(meta.submittedAt)} from IP ${meta.ip}`, 9);
  y -= 8;
  for (const s of APP_FIELDS) {
    if (!s.fields.some((f) => (values[f.key] || "").trim())) continue;
    y -= 4;
    write(s.section.toUpperCase(), 10, bold);
    for (const f of s.fields) {
      const v = (values[f.key] || "").trim();
      if (!v) continue;
      const before = y;
      write(f.label, 9, bold, M, 200);
      const after = y;
      y = before;
      write(v, 10, helv, M + 210, W - 2 * M - 210);
      y = Math.min(y, after) - 2;
    }
  }
  if (meta.people?.length) {
    y -= 4;
    write("OWNERS AND PERSONAL GUARANTORS - PERSONAL CREDIT AUTHORIZATION", 10, bold);
    write(`Each person below signed this authorization: "${CREDIT_AUTH_TEXT}"`, 9);
    write("Dates of birth and full Social Security numbers are kept in a separate confidential file.", 8);
    meta.people.forEach((p, i) => {
      write(`${i + 1}. ${p.name} - ${p.role}`, 10, bold);
      write(`Home address: ${p.homeAddress.replace(/\s*\n\s*/g, ", ")}`, 9);
      write(`SSN: ${maskSsn(p.ssn)}    Authorization signed electronically by: ${p.signature}`, 9);
    });
  }
  y -= 8;
  write("CERTIFICATION", 10, bold);
  write(CERTIFY_TEXT, 9);
  write(`Agreed and signed electronically by: ${meta.signedName}`, 10, bold);
  if (meta.files.length) {
    y -= 6;
    write("UPLOADED FILES", 10, bold);
    for (const f of meta.files) write(`• ${f}`, 9);
  }
  return Buffer.from(await doc.save());
}

export async function submitApplication(
  storage: Storage,
  rec: AppLink,
  values: Record<string, string>,
  signedName: string,
  files: { name: string; data: Buffer }[],
  ip: string,
  people: Person[] = [],
) {
  const now = new Date();
  const business = safeName(values.businessName || rec.prospect || "Applicant").slice(0, 80);
  const suite = (values.suite || rec.suite || "").replace(/[^\w-]/g, "");
  const folder = `${folderPath("pendingDeals")}/${suite ? `Unit ${suite} - ${business}` : `Prospect - ${business}`}`;
  await storage.ensureFolder(folder);
  const stamp = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

  const saved: string[] = [];
  for (const f of files) {
    let name = safeName(f.name).slice(-120);
    if (await storage.exists(`${folder}/${name}`)) name = name.replace(/(\.[^.]+)?$/, ` (${stamp} ${now.getTime() % 100000})$1`);
    await storage.upload(`${folder}/${name}`, f.data);
    saved.push(name);
  }
  const pdfName = `Tenant Application - ${business} - ${stamp}.pdf`;
  await storage.upload(`${folder}/${pdfName}`, await applicationPdf(values, { suite, submittedAt: now.toISOString(), ip, signedName, files: saved, people }));

  // Full SSNs and dates of birth go only into a confidential PDF in the hidden data folder (never in emails or the folder above).
  let creditAuthPath: string | undefined;
  if (people.length) {
    const dir = `${folderPath("pendingDeals")}/${META_FOLDER}/credit-authorizations`;
    await storage.ensureFolder(dir);
    creditAuthPath = `${dir}/CONFIDENTIAL - Credit Authorization - ${business}${suite ? ` - Unit ${suite}` : ""} - ${stamp} ${now.getTime() % 100000}.pdf`;
    await storage.upload(creditAuthPath, await creditAuthPdf(people, { business: values.businessName || business, suite, submittedAt: now.toISOString(), ip }));
  }
  const peopleRec = people.map((p) => ({ name: p.name, role: p.role, homeAddress: p.homeAddress, ssnLast4: ssnLast4(p.ssn), signature: p.signature }));

  rec.submissions.push({ at: now.toISOString(), folder, files: [pdfName, ...saved], businessName: values.businessName || "", ip, values, signedName, people: peopleRec, creditAuthPath });
  await saveLink(storage, rec);

  // Alert the broker on every submission.
  const to = [rec.createdBy.email, ...config.lease.applicationAlertEmails, ...(rec.notify || [])]
    .map((e) => (e || "").toLowerCase())
    .filter((e, i, a) => e && a.indexOf(e) === i);
  if (emailEnabled() && to.length) {
    const folderLink = await storage.webLink(folder).catch(() => null);
    await sendMail({
      to,
      replyTo: values.email || undefined,
      subject: `New tenant application: ${values.businessName || rec.prospect}${suite ? ` – Suite ${suite}` : ""}`,
      text:
        `A tenant application was just submitted.\n\n` +
        `Business: ${values.businessName}\nContact: ${values.contactName} (${values.contactTitle})\nEmail: ${values.email}\nPhone: ${values.phone}\n` +
        `Suite: ${suite || "not specified"}\nUse: ${values.businessType}\nFiles: ${[pdfName, ...saved].join(", ")}\n` +
        (people.length
          ? `Personal credit authorizations signed by: ${people.map((p) => `${p.name} (${p.role})`).join("; ")}\n` +
            `Their dates of birth and Social Security numbers are in the confidential file ${creditAuthPath} (not in this email).\n`
          : "") +
        `\n` +
        `Saved in Egnyte: ${folder}${folderLink ? `\n${folderLink}` : ""}\n\nYou can pick these files in the app's New Lease wizard (Step 2) to pre-fill the lease.`,
    }).catch((e) => console.error("[apply] alert email failed:", (e as Error).message));
  }
  return { folder, files: [pdfName, ...saved] };
}
