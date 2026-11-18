// Builds the Supabase auth emails in supabase/templates/ from one shared layout, so
// they match the app: Figtree, the neutral palette, the smiley logo, pill buttons.
// Run `node scripts/build-emails.mjs`, then paste each file into
// Supabase → Authentication → Emails → Templates (or see supabase/templates/README.md).
//
// Email clients ignore most CSS, so everything is inline and laid out with tables.
// Apple Mail and iOS Mail load Figtree and follow dark mode; others fall back to the
// system font and the light colours.

import { mkdirSync, writeFileSync } from "node:fs";

const SITE = "https://jub-zeta.vercel.app";
const FONT = "Figtree, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const light = { bg: "#f6f6f3", surface: "#ffffff", line: "#e4e4df", ink: "#151513", ink2: "#55554f", ink3: "#6f6f68" };
const dark = { bg: "#111110", surface: "#1b1b19", line: "#2b2b28", ink: "#f4f4f0", ink2: "#b6b6ae", ink3: "#909088" };

function layout({ preheader, title, body, button, after }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${title}</title>
<link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
  body { margin: 0; padding: 0; }
  a.btn:hover { opacity: 0.85; }
  @media (prefers-color-scheme: dark) {
    .bg { background: ${dark.bg} !important; }
    .card { background: ${dark.surface} !important; border-color: ${dark.line} !important; }
    .ink { color: ${dark.ink} !important; }
    .ink2 { color: ${dark.ink2} !important; }
    .ink3, .ink3 a { color: ${dark.ink3} !important; }
    .btn { background: ${dark.ink} !important; color: ${dark.bg} !important; }
    .rule { border-color: ${dark.line} !important; }
  }
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:${light.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" style="background:${light.bg};">
  <tr>
    <td align="center" style="padding:40px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:440px;">
        <tr>
          <td style="padding:0 4px 20px;">
            <a href="${SITE}" style="text-decoration:none;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:10px;">
                    <img src="${SITE}/logo.png" width="36" height="36" alt="" style="display:block;border:0;width:36px;height:36px;">
                  </td>
                  <td class="ink" style="vertical-align:middle;font-family:${FONT};font-size:30px;font-weight:800;letter-spacing:-0.03em;line-height:1;color:${light.ink};">jub</td>
                </tr>
              </table>
            </a>
          </td>
        </tr>
        <tr>
          <td class="card" style="background:${light.surface};border:1px solid ${light.line};border-radius:20px;padding:28px 24px;">
            <h1 class="ink" style="margin:0;font-family:${FONT};font-size:24px;font-weight:700;letter-spacing:-0.015em;line-height:1.25;color:${light.ink};">${title}</h1>
            <p class="ink2" style="margin:8px 0 0;font-family:${FONT};font-size:16px;line-height:1.5;color:${light.ink2};">${body}</p>
            ${
              button
                ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
              <tr>
                <td>
                  <a class="btn" href="${button.href}" style="display:inline-block;background:${light.ink};color:${light.bg};font-family:${FONT};font-size:16px;font-weight:600;line-height:1;text-decoration:none;padding:15px 26px;border-radius:999px;">${button.label}</a>
                </td>
              </tr>
            </table>`
                : ""
            }
            ${after ?? ""}
            ${
              button
                ? `<p class="ink3 rule" style="margin:24px 0 0;padding-top:16px;border-top:1px solid ${light.line};font-family:${FONT};font-size:13px;line-height:1.5;color:${light.ink3};">Button not working? Paste this link into your browser:<br><a href="${button.href}" style="color:${light.ink3};word-break:break-all;">${button.href}</a></p>`
                : ""
            }
          </td>
        </tr>
        <tr>
          <td class="ink3" style="padding:20px 4px 0;font-family:${FONT};font-size:13px;line-height:1.5;color:${light.ink3};">
            You're getting this because of your jub account, {{ .Email }}. If this wasn't you, you can ignore it.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>
`;
}

const code = (label) => `<p class="ink2" style="margin:20px 0 0;font-family:${FONT};font-size:14px;color:${light.ink2};">${label}</p>
            <p class="ink" style="margin:4px 0 0;font-family:${FONT};font-size:28px;font-weight:700;letter-spacing:0.12em;color:${light.ink};">{{ .Token }}</p>`;

// Subjects go in the dashboard next to each template.
const templates = {
  confirmation: {
    subject: "Confirm your jub account",
    html: layout({
      preheader: "One tap to finish setting up jub.",
      title: "Confirm your email",
      body: "Thanks for signing up. Confirm this is your email and you'll go straight to setting your goals.",
      button: { href: "{{ .ConfirmationURL }}", label: "Confirm email" },
    }),
  },
  magic_link: {
    subject: "Your jub sign-in link",
    html: layout({
      preheader: "Sign in to jub.",
      title: "Sign in to jub",
      body: "Tap the button to sign in. The link works once and expires soon.",
      button: { href: "{{ .ConfirmationURL }}", label: "Sign in" },
    }),
  },
  recovery: {
    subject: "Reset your jub password",
    html: layout({
      preheader: "Choose a new password for jub.",
      title: "Reset your password",
      body: "Someone asked to reset the password for this account. Tap the button to choose a new one.",
      button: { href: "{{ .ConfirmationURL }}", label: "Reset password" },
    }),
  },
  email_change: {
    subject: "Confirm your new email for jub",
    html: layout({
      preheader: "Confirm the change to your jub email.",
      title: "Confirm your new email",
      body: "Confirm you want to change your jub email from {{ .Email }} to {{ .NewEmail }}.",
      button: { href: "{{ .ConfirmationURL }}", label: "Confirm change" },
    }),
  },
  invite: {
    subject: "You're invited to jub",
    html: layout({
      preheader: "Someone invited you to jub.",
      title: "You're invited",
      body: "You've been invited to jub, a food and workout tracker. Accept to set up your account.",
      button: { href: "{{ .ConfirmationURL }}", label: "Accept invite" },
    }),
  },
  reauthentication: {
    subject: "Your jub confirmation code",
    html: layout({
      preheader: "Your jub confirmation code.",
      title: "Confirm it's you",
      body: "Enter this code in jub to continue.",
      after: code("Your code"),
    }),
  },
};

const dir = new URL("../supabase/templates/", import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [name, t] of Object.entries(templates)) {
  writeFileSync(new URL(`${name}.html`, dir), t.html);
}
writeFileSync(new URL("subjects.json", dir), JSON.stringify(Object.fromEntries(Object.entries(templates).map(([k, t]) => [k, t.subject])), null, 2) + "\n");
console.log(`Wrote ${Object.keys(templates).length} templates to supabase/templates/`);
