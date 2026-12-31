/**
 * The staff guide of known problems (6.71), shown on the Troubleshoot page: what the person sees,
 * why it happens and what to do. Kept short and plain; each has an id so a diagnosis can link to it
 * (/admin/troubleshoot#<id>).
 */
export interface KnownProblem {
  id: string;
  title: string;
  symptom: string;
  cause: string;
  fix: string;
}

export const KNOWN_PROBLEMS: readonly KnownProblem[] = [
  {
    id: 'old-link',
    title: 'The link in the invitation or password email does not work',
    symptom: 'The page says the link is invalid or has ended.',
    cause:
      'Only the newest link works: sending the invitation again ends the earlier ones. Links also end after their time (invitations last longer than password links), and each link works once.',
    fix: 'Open the partner, Access tab, and send a new link. Tell them to use the newest email only. If they already chose a password, they should sign in instead.',
  },
  {
    id: 'wrong-address',
    title: 'They type a different email address than the one we have',
    symptom: 'Sign-in says the email or password is wrong, although the password is right.',
    cause:
      'Gmail ignores dots and anything after a +, so the person gets our emails at "ja.ne@gmail.com" but types "jane@gmail.com". A typo when they were added does the same.',
    fix: 'Search their address on this page: it shows the account it most likely meant. Tell them the exact address, or correct it on the Access tab and send a new link.',
  },
  {
    id: 'wrong-password',
    title: 'Wrong password',
    symptom: 'Sign-in says the email or password is wrong.',
    cause:
      'The password they type is not the one they chose (often a password manager filled in an old one).',
    fix: 'Send a new password link from the Access tab, or tell them to use "Forgot password" or "Email me a code" on the sign-in page.',
  },
  {
    id: 'too-many-tries',
    title: 'Too many tries',
    symptom: 'Sign-in says to wait and try again.',
    cause: 'After 5 tries in a minute from the same internet connection, sign-in pauses for up to a minute.',
    fix: 'Nothing to unblock: they wait a minute, then try once with care, or send a new link.',
  },
  {
    id: 'not-approved',
    title: 'Waiting for approval, suspended or closed',
    symptom: 'Sign-in says the account is waiting for approval or is not active.',
    cause: 'Only active partners can sign in.',
    fix: 'Approve or reactivate them at the top of their page, if that is right.',
  },
  {
    id: 'in-app-browser',
    title: 'Signed in, but straight back at the sign-in page',
    symptom: 'The password works, then the page asks them to sign in again.',
    cause:
      'The browser did not keep the sign-in: often the built-in browser of an email or chat app (Gmail, Instagram, WhatsApp), or blocked cookies.',
    fix: 'Tell them to open the site in Chrome or Safari themselves (copy the address), and allow cookies for it.',
  },
  {
    id: 'two-step',
    title: 'The two-step code does not work',
    symptom: 'After the password, the code from their authenticator app is refused.',
    cause: 'The phone clock is wrong, they use a code from another account, or they lost the phone.',
    fix: 'Tell them to set the phone clock to automatic or use a backup code. If they lost the phone, turn two-step sign-in off on the Access tab; they can turn it on again after.',
  },
  {
    id: 'no-email',
    title: 'The email never arrives',
    symptom: 'No invitation, link or code in their inbox.',
    cause: 'It went to spam, the address has a typo, or sending failed.',
    fix: "Look at the partner's Emails tab: it shows whether each email was sent. Ask them to check spam, correct the address if needed, and send it again.",
  },
  {
    id: 'other-site',
    title: 'They use another address of the site',
    symptom: 'Sign-in does not know them, though everything is right.',
    cause:
      'Staging and the live site have separate accounts. A bookmark or an old email can point to the other one.',
    fix: 'The sign-in record shows the site of each try. Send them the right address.',
  },
  {
    id: 'sale-not-credited',
    title: 'A sale is not credited to the partner',
    symptom: 'The partner says a trader bought through them, but the sale is not theirs.',
    cause:
      'The trader came through another link or code later (the newest wins, within the cookie time), the promo code had ended, or the sale is waiting for fraud review.',
    fix: "Search the sale's ID or the promo code on this page: it says who got the sale and why.",
  },
  {
    id: 'reference',
    title: 'They send a screenshot with "Ref"',
    symptom: 'An error message with a short reference such as "Ref K7Q2MX".',
    cause: 'Every sign-in error has a reference.',
    fix: 'Type the reference on this page: it shows the person, what happened and what to do.',
  },
];
