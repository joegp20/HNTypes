// emailUtils.ts  (repo: joegp20/HNTypes)
// Display text that email clients (Gmail, Outlook, Apple Mail) should NOT
// auto-convert into links: street addresses, phone numbers, dates, domains.
//  • Wrapped in an href-less <a> so Gmail won't add its own link
//  • Zero-width non-joiners next to spaces/punctuation break pattern detection
// Visually identical to plain text. The text is HTML-escaped for you.

export const noAutoLink = (text: string, color = "#333333"): string =>
  `<a style="color:${color};text-decoration:none;cursor:text;">` +
  escapeHtml(text).replace(/([ .,@\-\/:])/g, "&zwnj;$1") +
  `</a>`;

// Escape text/attribute values so special characters don't break the HTML
export const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;")
   .replace(/</g, "&lt;")
   .replace(/>/g, "&gt;")
   .replace(/"/g, "&quot;")
   .replace(/'/g, "&#39;");

// Text link: shows `label`, links to `url`
export const emailLink = (url: string, label: string): string =>
  `<a href="${escapeHtml(url)}" target="_blank" ` +
  `style="color:#1a73e8;text-decoration:underline;">${escapeHtml(label)}</a>`;

// Image link: shows the image at `imgSrc`, links to `url`
export const emailImageLink = (
  url: string,
  imgSrc: string,
  alt: string,
  width = 200,
): string =>
  `<a href="${escapeHtml(url)}" target="_blank">` +
  `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(alt)}" width="${width}" ` +
  `style="display:block;border:0;outline:none;" /></a>`;

// Button link: email-client-safe button
export const emailButton = (
  url: string,
  label: string,
  color = "#1a73e8",
): string =>
  `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:16px 0;">` +
  `<tr><td style="border-radius:6px;background:${color};">` +
  `<a href="${escapeHtml(url)}" target="_blank" ` +
  `style="display:inline-block;padding:12px 24px;font-family:Arial,sans-serif;` +
  `font-size:16px;color:#ffffff;text-decoration:none;font-weight:bold;">` +
  `${escapeHtml(label)}</a></td></tr></table>`;