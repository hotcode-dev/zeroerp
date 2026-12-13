export type EmailLocale = "en" | "th";

export interface RenderedEmailContent {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function wrapHtmlCard(title: string, bodyHtml: string, footer: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:24px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#18181b;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:10px;padding:28px;">
    <h1 style="margin:0 0 16px;font-size:18px;line-height:1.4;color:#09090b;">${escapeHtml(title)}</h1>
    ${bodyHtml}
    <hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0 12px;" />
    <p style="margin:0;font-size:12px;color:#71717a;">${escapeHtml(footer)}</p>
  </div>
</body>
</html>`;
}

export function renderInviteEmail(input: {
  orgName: string;
  displayName?: string;
  inviteUrl: string;
  expiresHours: number;
  locale?: EmailLocale;
}): RenderedEmailContent {
  const locale = input.locale ?? "en";
  const safeOrg = escapeHtml(input.orgName);
  const greetingName = input.displayName?.trim() || (locale === "th" ? "คุณ" : "there");
  const safeName = escapeHtml(greetingName);
  const safeUrl = escapeHtml(input.inviteUrl);
  const hours = Math.max(1, Math.round(input.expiresHours));

  if (locale === "th") {
    const subject = `คำเชิญเข้าร่วม ${input.orgName} บน ZeroERP`;
    const text = [
      `สวัสดี ${greetingName},`,
      "",
      `คุณได้รับเชิญให้เข้าร่วม ${input.orgName} บน ZeroERP`,
      `เปิดลิงก์ด้านล่างเพื่อตั้งรหัสผ่านและเริ่มใช้งาน (ลิงก์หมดอายุภายใน ${hours} ชั่วโมง):`,
      "",
      input.inviteUrl,
      "",
      "หากคุณไม่ได้คาดหวังอีเมลนี้ สามารถละเว้นได้",
    ].join("\n");
    const html = wrapHtmlCard(
      `คำเชิญเข้าร่วม ${input.orgName}`,
      `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">สวัสดี ${safeName},</p>
<p style="margin:0 0 18px;font-size:14px;line-height:1.6;">คุณได้รับเชิญให้เข้าร่วม <strong>${safeOrg}</strong> บน ZeroERP ลิงก์แบบใช้ครั้งเดียวนี้จะหมดอายุภายใน ${hours} ชั่วโมง</p>
<p style="margin:0 0 18px;"><a href="${safeUrl}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px;font-weight:600;">ยอมรับคำเชิญ</a></p>
<p style="margin:0;font-size:12px;color:#52525b;word-break:break-all;">หรือคัดลอกลิงก์: ${safeUrl}</p>`,
      "หากคุณไม่ได้คาดหวังคำเชิญนี้ สามารถละเว้นอีเมลนี้ได้",
    );
    return { subject, text, html };
  }

  const subject = `You're invited to join ${input.orgName} on ZeroERP`;
  const text = [
    `Hi ${greetingName},`,
    "",
    `You have been invited to join ${input.orgName} on ZeroERP.`,
    `Open the one-time link below to accept your invite (expires in ${hours} hours):`,
    "",
    input.inviteUrl,
    "",
    "If you were not expecting this invitation, you can safely ignore this email.",
  ].join("\n");
  const html = wrapHtmlCard(
    `Join ${input.orgName} on ZeroERP`,
    `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Hi ${safeName},</p>
<p style="margin:0 0 18px;font-size:14px;line-height:1.6;">You have been invited to join <strong>${safeOrg}</strong> on ZeroERP. This one-time link expires in ${hours} hours.</p>
<p style="margin:0 0 18px;"><a href="${safeUrl}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px;font-weight:600;">Accept Invitation</a></p>
<p style="margin:0;font-size:12px;color:#52525b;word-break:break-all;">Or copy this link: ${safeUrl}</p>`,
    "If you were not expecting this invitation, you can safely ignore this email.",
  );
  return { subject, text, html };
}

export function renderPasswordResetEmail(input: {
  orgName: string;
  displayName?: string;
  resetUrl: string;
  expiresHours: number;
  locale?: EmailLocale;
}): RenderedEmailContent {
  const locale = input.locale ?? "en";
  const safeOrg = escapeHtml(input.orgName);
  const greetingName = input.displayName?.trim() || (locale === "th" ? "คุณ" : "there");
  const safeName = escapeHtml(greetingName);
  const safeUrl = escapeHtml(input.resetUrl);
  const hours = Math.max(1, Math.round(input.expiresHours));

  if (locale === "th") {
    const subject = `รีเซ็ตรหัสผ่าน ZeroERP (${input.orgName})`;
    const text = [
      `สวัสดี ${greetingName},`,
      "",
      `ผู้ดูแลระบบของ ${input.orgName} ได้สร้างลิงก์รีเซ็ตรหัสผ่านสำหรับบัญชี ZeroERP ของคุณ`,
      `เปิดลิงก์ด้านล่างเพื่อตั้งรหัสผ่านใหม่ (ลิงก์หมดอายุภายใน ${hours} ชั่วโมง):`,
      "",
      input.resetUrl,
      "",
      "หากคุณไม่ได้ขอรีเซ็ตรหัสผ่าน โปรดติดต่อผู้ดูแลระบบของคุณ",
    ].join("\n");
    const html = wrapHtmlCard(
      `รีเซ็ตรหัสผ่าน (${input.orgName})`,
      `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">สวัสดี ${safeName},</p>
<p style="margin:0 0 18px;font-size:14px;line-height:1.6;">ผู้ดูแลระบบของ <strong>${safeOrg}</strong> ได้สร้างลิงก์แบบใช้ครั้งเดียวเพื่อรีเซ็ตรหัสผ่านของคุณ (หมดอายุภายใน ${hours} ชั่วโมง)</p>
<p style="margin:0 0 18px;"><a href="${safeUrl}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px;font-weight:600;">ตั้งรหัสผ่านใหม่</a></p>
<p style="margin:0;font-size:12px;color:#52525b;word-break:break-all;">หรือคัดลอกลิงก์: ${safeUrl}</p>`,
      "หากคุณไม่ได้ขอรีเซ็ตรหัสผ่าน โปรดติดต่อผู้ดูแลระบบของคุณ",
    );
    return { subject, text, html };
  }

  const subject = `Reset your ZeroERP password (${input.orgName})`;
  const text = [
    `Hi ${greetingName},`,
    "",
    `An administrator of ${input.orgName} generated a password reset link for your ZeroERP account.`,
    `Open the one-time link below to choose a new password (expires in ${hours} hours):`,
    "",
    input.resetUrl,
    "",
    "If you did not request this reset, contact your workspace administrator.",
  ].join("\n");
  const html = wrapHtmlCard(
    `Reset your password (${input.orgName})`,
    `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Hi ${safeName},</p>
<p style="margin:0 0 18px;font-size:14px;line-height:1.6;">An administrator of <strong>${safeOrg}</strong> generated a one-time password reset link for your account (expires in ${hours} hours).</p>
<p style="margin:0 0 18px;"><a href="${safeUrl}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px;font-weight:600;">Reset Password</a></p>
<p style="margin:0;font-size:12px;color:#52525b;word-break:break-all;">Or copy this link: ${safeUrl}</p>`,
    "If you did not request this reset, contact your workspace administrator.",
  );
  return { subject, text, html };
}

export function renderTestEmail(input: {
  orgName: string;
  provider: string;
  locale?: EmailLocale;
}): RenderedEmailContent {
  const locale = input.locale ?? "en";
  if (locale === "th") {
    return {
      subject: `ทดสอบการส่งอีเมล ZeroERP (${input.orgName})`,
      text: `การตั้งค่าการส่งอีเมล (${input.provider}) สำหรับ ${input.orgName} ทำงานเรียบร้อย`,
      html: wrapHtmlCard(
        `ทดสอบการส่งอีเมลสำเร็จ`,
        `<p style="margin:0;font-size:14px;line-height:1.6;">การตั้งค่าการส่งอีเมล (<code>${escapeHtml(input.provider)}</code>) สำหรับ <strong>${escapeHtml(input.orgName)}</strong> ทำงานเรียบร้อย</p>`,
        "ZeroERP Email Delivery Test",
      ),
    };
  }
  return {
    subject: `ZeroERP email delivery test (${input.orgName})`,
    text: `Email delivery (${input.provider}) is configured and working for ${input.orgName}.`,
    html: wrapHtmlCard(
      "Email delivery test succeeded",
      `<p style="margin:0;font-size:14px;line-height:1.6;">Email delivery (<code>${escapeHtml(input.provider)}</code>) is configured and working for <strong>${escapeHtml(input.orgName)}</strong>.</p>`,
      "ZeroERP Email Delivery Test",
    ),
  };
}
