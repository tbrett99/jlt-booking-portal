import { escapeBookingEmailText } from "../shared/booking-email-reference";

const REMITTANCES_URL = "https://portal.thejltgroup.co.uk/commissions?tab=remittances&returnTo=%2Fcommissions%3Ftab%3Dremittances";
const COMMISSIONS_EMAIL = "commissions@thejltgroup.co.uk";
const ORBIT_PTS_REMINDER = "Please note: your remittance may not exactly match the figures shown in Orbit. Orbit is a guide; PTS is the source of truth for exact booking costs.";

/**
 * Email-only presentation of the existing remittance/payment notification.
 * Does not select recipients, calculate amounts, change stored notifications,
 * or infer whether payment has been sent or received.
 */
export function renderRemittanceAgentEmail(agentName: string, notificationContent: string): string {
  const emailContent = notificationContent
    .replace(/memberships@thejltgroup\.co\.uk/gi, COMMISSIONS_EMAIL)
    .replace(/^Total: (?=£)/m, "Your total: ");
  const body = escapeBookingEmailText(emailContent).replace(/\n/g, "<br>");

  return `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#414141;line-height:1.5;">
<p style="margin:0 0 16px;">Hi ${escapeBookingEmailText(agentName)},</p>
<p style="margin:0 0 20px;">${body}</p>
<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">
<tr><td bgcolor="#02E6D2" style="background-color:#02E6D2;border-radius:4px;text-align:center;">
<a href="${escapeBookingEmailText(REMITTANCES_URL)}" style="display:inline-block;padding:12px 20px;border:1px solid #02E6D2;border-radius:4px;font-family:Arial,sans-serif;font-size:15px;font-weight:700;line-height:20px;color:#414141;text-decoration:none;">View my remittances</a>
</td></tr>
</table>
<p style="margin:0 0 16px;">${ORBIT_PTS_REMINDER}</p>
<p style="margin:0 0 16px;">If you have any questions, please contact <a href="mailto:${COMMISSIONS_EMAIL}" style="color:#414141;text-decoration:underline;">${COMMISSIONS_EMAIL}</a>.</p>
<p style="margin:0;">The JLT Group Team</p>
</div>`;
}
