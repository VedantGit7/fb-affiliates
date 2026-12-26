// The email transport moved to @fb/mail in step 1.10 (the worker sends emails too).
export {
  activeTransport,
  defaultFrom,
  htmlToText,
  type MailAttachment,
  type MailMessage,
  type MailResult,
  type MailTransportName,
  sendMail,
} from '@fb/mail';
