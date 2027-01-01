import { Router, type IRouter } from "express";
import { randomBytes } from "crypto";
import { pool } from "@workspace/db";
import { requireAdmin } from "../middleware/requireAdmin";
import { sendEmail } from "../lib/email";

const router: IRouter = Router();
router.use("/admin", requireAdmin);
const selectFields = `id, reference_number, first_name, last_name, email, phone, nationality, date_of_birth, passport_number, passport_expiry, current_address, permit_type, employer_name, company_name, employer_country, job_title, job_salary, start_date, contract_duration, has_passport, has_job_offer, has_medical_cert, has_criminal_record, has_photos, has_education_cert, passport_copy_data, photo_data, medical_cert_data, criminal_record_data, employer_logo_data, status, payment_status, payment_method, receipt_url, receipt_filename, payment_rejection_reason, admin_notes, created_at`;
function text(v: unknown, fallback = ""): string { return typeof v === "string" && v.trim() ? v.trim() : fallback; }
function dataUrl(v: unknown): string | null { return typeof v === "string" && v.startsWith("data:") && v.includes(";base64,") && v.length <= 4_000_000 ? v : null; }
function newReference(): string { return `MVA-ADM-${new Date().getFullYear()}-${randomBytes(4).toString("hex").toUpperCase()}`; }
// Search work-permit records by recipient email so an admin can resend a missed payment email.
router.get("/admin/email-search", async (req, res): Promise<void> => {
  const email = text(req.query.email).toLowerCase();
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
    res.status(400).json({ error: "Enter a valid recipient email address" });
    return;
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, reference_number, first_name, last_name, email, job_title, employer_name,
              status, payment_status, created_at
       FROM work_permits WHERE LOWER(email) = $1 ORDER BY created_at DESC LIMIT 50`,
      [email]
    );
    res.json({ results: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not search email records" });
  }
});

router.post("/admin/email-resend/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const emailType = text(req.body?.emailType);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid record ID" });
    return;
  }
  if (emailType !== "payment-confirmed") {
    res.status(400).json({ error: "Unsupported email type" });
    return;
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, reference_number, first_name, email, payment_status
       FROM work_permits WHERE id = $1 LIMIT 1`,
      [id]
    );
    if (!rows.length) {
      res.status(404).json({ error: "Work permit record not found" });
      return;
    }
    const permit = rows[0];
    if (permit.payment_status !== "paid") {
      res.status(409).json({ error: "Payment is not marked as paid; confirmation email was not sent" });
      return;
    }
    await sendEmail({
      to: permit.email,
      subject: `Payment Confirmed & Under Review — ${permit.reference_number}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden"><div style="background:#16a34a;padding:20px;text-align:center;color:#fff"><h2 style="margin:0">Payment Confirmed &amp; Under Review / Plata a fost confirmată</h2><p>Ref: ${permit.reference_number}</p></div><div style="padding:24px;color:#374151;line-height:1.6"><p>Dear ${permit.first_name},</p><p>We have successfully verified and accepted the payment for your work permit application.</p><p>Your application is now being reviewed. We will contact you when there is an update.</p><p>Best regards,<br>Moldova Visa Assist Team</p></div></div>`,
    });
    res.json({ success: true, message: "Payment confirmation email sent", email: permit.email });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "Email could not be sent. Check Brevo/Render logs and try again." });
  }
});

router.get("/admin/file-search/:referenceNumber", async (req, res): Promise<void> => {
  const referenceNumber = text(req.params.referenceNumber).toUpperCase();
  if (!referenceNumber) { res.status(400).json({ error: "File Number is required" }); return; }
  const { rows } = await pool.query(`SELECT ${selectFields} FROM work_permits WHERE reference_number = $1 LIMIT 1`, [referenceNumber]);
  if (rows.length) { res.json({ application: rows[0], sourceType: "work_permit" }); return; }
  res.status(404).json({ error: "File Number not found" });
});
router.post("/admin/file-search", async (req, res): Promise<void> => {
  const b = req.body ?? {};
  const referenceNumber = text(b.referenceNumber, newReference()).toUpperCase();
  const required = ["firstName","lastName","email","phone","nationality","dateOfBirth","passportNumber","passportExpiry","currentAddress","permitType","employerName","employerCountry","jobTitle","jobSalary","startDate","contractDuration"];
  for (const field of required) if (!text(b[field])) { res.status(400).json({ error: `Missing required field: ${field}` }); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(b.email))) { res.status(400).json({ error: "Invalid email address" }); return; }
  const docs = { passportCopyData: dataUrl(b.passportCopyData), photoData: dataUrl(b.photoData), medicalCertData: dataUrl(b.medicalCertData), criminalRecordData: dataUrl(b.criminalRecordData), employerLogoData: dataUrl(b.employerLogoData) };
  try {
    const { rows } = await pool.query(`INSERT INTO work_permits (reference_number, first_name, last_name, email, phone, nationality, date_of_birth, passport_number, passport_expiry, current_address, permit_type, employer_name, company_name, employer_country, job_title, job_salary, start_date, contract_duration, has_passport, has_job_offer, has_medical_cert, has_criminal_record, has_photos, has_education_cert, passport_copy_data, photo_data, medical_cert_data, criminal_record_data, employer_logo_data, status, payment_status, payment_method, admin_notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32) RETURNING ${selectFields}`, [referenceNumber,text(b.firstName),text(b.lastName),text(b.email).toLowerCase(),text(b.phone),text(b.nationality),text(b.dateOfBirth),text(b.passportNumber),text(b.passportExpiry),text(b.currentAddress),text(b.permitType),text(b.employerName),text(b.companyName)||null,text(b.employerCountry),text(b.jobTitle),text(b.jobSalary),text(b.startDate),text(b.contractDuration),Boolean(b.hasPassport),Boolean(b.hasJobOffer),Boolean(b.hasMedicalCert),Boolean(b.hasCriminalRecord),Boolean(b.hasPhotos),Boolean(b.hasEducationCert),docs.passportCopyData,docs.photoData,docs.medicalCertData,docs.criminalRecordData,docs.employerLogoData,text(b.status,"submitted"),text(b.paymentStatus,"unpaid"),text(b.paymentMethod)||null,text(b.adminNotes)||null]);
    res.status(201).json({ success: true, application: rows[0] });
  } catch (err: any) { if (err?.code === "23505") res.status(409).json({ error: "That File Number already exists" }); else { console.error(err); res.status(500).json({ error: "Failed to create file" }); } }
});
router.delete("/admin/file-search/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id); if (!Number.isInteger(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  try { const result = await pool.query("DELETE FROM work_permits WHERE id = $1", [id]); if (!result.rowCount) { res.status(404).json({ error: "File not found" }); return; } res.json({ success: true }); }
  catch (err) { console.error(err); res.status(500).json({ error: "Could not delete file" }); }
});
router.patch("/admin/file-search/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id); if (!Number.isInteger(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const b = req.body ?? {};
  const map: Record<string,string> = { referenceNumber:"reference_number", firstName:"first_name", lastName:"last_name", email:"email", phone:"phone", nationality:"nationality", dateOfBirth:"date_of_birth", passportNumber:"passport_number", passportExpiry:"passport_expiry", currentAddress:"current_address", permitType:"permit_type", employerName:"employer_name", companyName:"company_name", employerCountry:"employer_country", jobTitle:"job_title", jobSalary:"job_salary", startDate:"start_date", contractDuration:"contract_duration", hasPassport:"has_passport", hasJobOffer:"has_job_offer", hasMedicalCert:"has_medical_cert", hasCriminalRecord:"has_criminal_record", hasPhotos:"has_photos", hasEducationCert:"has_education_cert", passportCopyData:"passport_copy_data", photoData:"photo_data", medicalCertData:"medical_cert_data", criminalRecordData:"criminal_record_data", employerLogoData:"employer_logo_data", status:"status", paymentStatus:"payment_status", paymentMethod:"payment_method", adminNotes:"admin_notes", paymentRejectionReason:"payment_rejection_reason" };
  const clauses:string[]=[]; const values:unknown[]=[]; let i=1;
  for (const [key,column] of Object.entries(map)) if (b[key] !== undefined) { clauses.push(`${column} = $${i++}`); if (["hasPassport","hasJobOffer","hasMedicalCert","hasCriminalRecord","hasPhotos","hasEducationCert"].includes(key)) values.push(Boolean(b[key])); else if (["passportCopyData","photoData","medicalCertData","criminalRecordData"].includes(key)) values.push(b[key] === null || b[key] === "" ? null : dataUrl(b[key])); else values.push(b[key] === null ? null : text(b[key])); }
  if (!clauses.length) { res.status(400).json({ error: "No fields to update" }); return; }
  values.push(id);
  try { const {rows}=await pool.query(`UPDATE work_permits SET ${clauses.join(", ")} WHERE id = $${i} RETURNING ${selectFields}`,values); if(!rows.length){res.status(404).json({error:"Application not found"});return;} res.json({success:true,application:rows[0]}); }
  catch(err:any){ if(err?.code==="23505") res.status(409).json({error:"That File Number already exists"}); else {console.error(err);res.status(500).json({error:"Could not save changes"});} }
});
export default router;
