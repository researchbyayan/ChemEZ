export const LEGAL_VERSION = '2026-12-26';
export const LEGAL_DATE = 'December 26, 2026';

export interface LegalSection {
  heading: string;
  body: string;
}

export const PRIVACY_SECTIONS: LegalSection[] = [
  {
    heading: 'What we collect',
    body: 'When you create an account, we store your name, email, birth year, country, optional school, study level, the Terms/Privacy version you accepted, and whether you opted in to update emails (off by default). When you use ChemEZ, we store your chats and compressed WebP versions of images you attach. If you save your own AI API key, it stays on your computer and is never sent to us.',
  },
  {
    heading: 'What we do not collect',
    body: 'We do not store your password (Neon Auth handles sign-in). We do not collect browsing history or anything outside ChemEZ. Local audio recorded for optional offline dictation stays on your computer and is deleted right after transcription.',
  },
  {
    heading: 'Where your data goes',
    body: 'Your account, profile, chats, and compressed images are stored with Neon. Your API key is not: it stays on your computer. If you sign in with Google, Google handles sign-in. If you sign in with Publik, Publik handles your Publik account and usage percentage. Your questions and up to 24 recent chat messages are sent to the AI provider you choose to generate answers. The app downloads its chemistry engine, and the dictation files if you set up dictation, from Hugging Face, which sees your computer’s IP address like any download site.',
  },
  {
    heading: 'Security',
    body: 'Chats are encrypted in transit (HTTPS) and at rest, not end-to-end encrypted. A saved API key is written to a private file in ChemEZ\u2019s data folder that only your computer user account can read. The file itself is not encrypted, because unsigned builds cannot reach the system keychain without asking you for a separate password. Anyone who can read your user account can read that file, so use a key you are willing to keep on this computer, and remove it in Model & API when you are done with it.',
  },
  {
    heading: 'How long we keep it & deletion',
    body: 'We keep your data until you request deletion. In Account → Your data you can download your profile and chats, delete all chats, or delete your account. You can also email labez@duck.com with Request data or Request deletion of data. Deletions are removed from active tables immediately and from backups within 30 days.',
  },
  {
    heading: 'Ages 13+ and your rights',
    body: 'ChemEZ is for users aged 13 and older. We block under-13 sign-ups and store nothing for them. You can view, download, edit, and delete your data at any time.',
  },
  {
    heading: 'Updates to this policy',
    body: 'When we update the Terms or Privacy Policy, we increase the version number and show a "We updated" screen at your next launch so you can review and accept the new version (or log out).',
  },
];

export const TERMS_SECTIONS: LegalSection[] = [
  {
    heading: 'Free to use, provided as is',
    body: 'ChemEZ is provided free of charge and "as is" without warranties of any kind. Features may change over time.',
  },
  {
    heading: 'Study tool: verify answers',
    body: 'AI-generated explanations, reactions, and mechanisms may contain errors. ChemEZ validates structure syntax locally, but cannot guarantee scientific or exam accuracy. Always verify work before submitting graded assignments.',
  },
  {
    heading: 'Your API key and costs',
    body: 'If you connect your own API key (such as OpenAI, Anthropic, or Gemini), you are responsible for keeping it safe and for any charges billed by your provider. Publik users must also follow Publik’s own terms.',
  },
  {
    heading: 'Fair use',
    body: 'Do not abuse, attack, or scrape ChemEZ or its services. We may suspend accounts that misuse the service.',
  },
  {
    heading: 'Template notice',
    body: 'These Terms and Privacy Policy are plain-language templates for review by the owner and are not legal advice.',
  },
];
