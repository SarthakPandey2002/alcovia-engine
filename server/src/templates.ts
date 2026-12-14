import type { Queryable } from './db.js';

export const TEMPLATE_VARS = ['student_name', 'parent_name', 'cro_name', 'link', 'reminder_no', 'max_reminders', 'step_label', 'detail', 'expires_in', 'reminder_note', 'share_note', 'summary', 'mentor_name', 'session_time'] as const;

export interface TemplateRow { key: string; description: string; text: string; email_subject: string; email_body: string }

export const DEFAULT_TEMPLATES: TemplateRow[] = [
  {
    key: 'parent_onboarding_link',
    description: 'Stage 2: first message to the parent with the secure onboarding form link',
    text: 'Hi {{parent_name}}, welcome to Alcovia! Please complete {{student_name}}\'s onboarding form here: {{link}} (link expires in {{expires_in}}). Your Alcovia contact is {{cro_name}}.',
    email_subject: 'Complete {{student_name}}\'s Alcovia onboarding',
    email_body: 'Hi {{parent_name}},\n\nWelcome to Alcovia! Please complete the onboarding form for {{student_name}}:\n{{link}}\n\nThis personal link expires in {{expires_in}} and works only for {{student_name}}. If you have any trouble, your Alcovia contact is {{cro_name}}.\n\nTeam Alcovia',
  },
  {
    key: 'cro_new_student',
    description: 'Stage 2: tells the assigned CRO a new student entered onboarding',
    text: 'New Alcovia student: {{student_name}} (parent {{parent_name}}) has entered onboarding. Parent form link sent.',
    email_subject: 'New student in onboarding: {{student_name}}',
    email_body: 'Hi {{cro_name}},\n\n{{student_name}} (parent: {{parent_name}}) just entered onboarding. We have sent the parent the form link and will remind them automatically.\n\nAlcovia Engine',
  },
  {
    key: 'parent_form_reminder',
    description: 'Stage 3: reminder to parent that the form is still pending',
    text: 'Reminder {{reminder_no}}/{{max_reminders}}: {{parent_name}}, {{student_name}}\'s Alcovia onboarding form is still pending. Complete it here: {{link}} {{reminder_note}}',
    email_subject: 'Reminder: complete {{student_name}}\'s onboarding',
    email_body: 'Hi {{parent_name}},\n\nThis is reminder {{reminder_no}} of {{max_reminders}}. The onboarding form for {{student_name}} is still pending:\n{{link}}\n\n{{reminder_note}}\n\nTeam Alcovia',
  },
  {
    key: 'cro_form_reminder',
    description: 'Stage 3: tells the CRO the parent has still not completed the form',
    text: 'FYI: {{parent_name}} has not completed {{student_name}}\'s onboarding form (reminder {{reminder_no}}/{{max_reminders}} sent).',
    email_subject: 'Parent form still pending: {{student_name}}',
    email_body: 'Hi {{cro_name}},\n\n{{parent_name}} has not yet completed the onboarding form for {{student_name}}. Reminder {{reminder_no}} of {{max_reminders}} was just sent.\n\nAlcovia Engine',
  },
  {
    key: 'parent_app_link',
    description: 'Stage 4: app download (APK) link to the parent after the form is submitted',
    text: 'Thanks {{parent_name}}! Please install the Alcovia app for {{student_name}}: {{link}} {{share_note}}',
    email_subject: 'Install the Alcovia app for {{student_name}}',
    email_body: 'Hi {{parent_name}},\n\nThank you for completing the form. Download the Alcovia app for {{student_name}} here:\n{{link}}\n\n{{share_note}}\n\nTeam Alcovia',
  },
  {
    key: 'student_app_link',
    description: 'Stage 4: app download (APK) link to the student',
    text: 'Hi {{student_name}}! Your Alcovia app is ready. Install it here and log in: {{link}}',
    email_subject: 'Your Alcovia app is ready',
    email_body: 'Hi {{student_name}},\n\nInstall the Alcovia app here:\n{{link}}\n\nSee you inside!',
  },
  {
    key: 'cro_form_completed',
    description: 'Stage 4: tells the CRO the parent finished the form',
    text: '{{parent_name}} completed the onboarding form for {{student_name}}. App links sent.',
    email_subject: 'Form completed: {{student_name}}',
    email_body: 'Hi {{cro_name}},\n\n{{parent_name}} completed the onboarding form for {{student_name}}. App download links have been sent.\n\nAlcovia Engine',
  },
  {
    key: 'parent_app_reminder',
    description: 'Stage 4: reminder to parent to install the app / have the student log in',
    text: 'Reminder {{reminder_no}}/{{max_reminders}}: {{student_name}} has not logged in to the Alcovia app yet. Install here: {{link}} {{reminder_note}}',
    email_subject: 'Reminder: install the Alcovia app for {{student_name}}',
    email_body: 'Hi {{parent_name}},\n\nReminder {{reminder_no}} of {{max_reminders}}: {{student_name}} has not logged in to the app yet.\n{{link}}\n\n{{reminder_note}}\n\nTeam Alcovia',
  },
  {
    key: 'student_app_reminder',
    description: 'Stage 4: reminder to the student to install and log in',
    text: 'Hi {{student_name}}, your Alcovia app is waiting! Install and log in: {{link}}',
    email_subject: 'Your Alcovia app is waiting',
    email_body: 'Hi {{student_name}},\n\nInstall and log in here:\n{{link}}',
  },
  {
    key: 'cro_app_reminder',
    description: 'Stage 4: tells the CRO the student still has not logged in',
    text: 'FYI: {{student_name}} has not logged in to the app yet (reminder {{reminder_no}}/{{max_reminders}} sent).',
    email_subject: 'App not installed yet: {{student_name}}',
    email_body: 'Hi {{cro_name}},\n\n{{student_name}} has not logged in to the app yet. Reminder {{reminder_no}} of {{max_reminders}} was sent to the parent/student.\n\nAlcovia Engine',
  },
  {
    key: 'cro_onboarding_complete',
    description: 'Stage 5: tells the CRO the student finished the in-app questions, with a recap of their answers',
    text: '{{student_name}} finished the Alcovia onboarding questions:\n{{summary}}',
    email_subject: '{{student_name}} finished onboarding',
    email_body: 'Hi {{cro_name}},\n\n{{student_name}} just finished the in-app onboarding. Here is what they told us:\n\n{{summary}}\n\nA good first call starts from these.\n\nAlcovia Engine',
  },
  {
    key: 'cro_escalation',
    description: 'Escalation to the CRO when automated reminders ran out',
    text: 'ACTION NEEDED: {{student_name}} is stuck at "{{step_label}}" after {{max_reminders}} reminders. Please call {{parent_name}}. {{detail}}',
    email_subject: 'Action needed: {{student_name}} stuck at {{step_label}}',
    email_body: 'Hi {{cro_name}},\n\nAutomated reminders are exhausted. {{student_name}} is still stuck at "{{step_label}}" after {{max_reminders}} reminders to {{parent_name}}.\n\n{{detail}}\n\nPlease reach out personally. Automation for this step has stopped.\n\nAlcovia Engine',
  },
  {
    key: 'student_log_nudge',
    description: 'Stage 6: nudge to student for today\'s missing study log',
    text: 'Hi {{student_name}}, you haven\'t logged today\'s study work yet. It takes 1 minute in the app!',
    email_subject: 'Log today\'s study work',
    email_body: 'Hi {{student_name}},\n\nYou haven\'t logged today\'s study work yet.',
  },
  {
    key: 'parent_log_nudge',
    description: 'Stage 6: second-level nudge to the parent',
    text: 'Hi {{parent_name}}, {{student_name}} hasn\'t submitted today\'s study log yet. A gentle nudge from you may help.',
    email_subject: '{{student_name}} has not logged today\'s study work',
    email_body: 'Hi {{parent_name}},\n\n{{student_name}} has not submitted today\'s study log yet.',
  },
  {
    key: 'cro_inactivity',
    description: 'Stage 6: repeated inactivity escalation to the CRO with context',
    text: 'ACTION NEEDED: {{student_name}} has missed their study log for several days. {{detail}}',
    email_subject: 'Inactivity: {{student_name}}',
    email_body: 'Hi {{cro_name}},\n\n{{student_name}} shows repeated inactivity.\n\n{{detail}}',
  },
  {
    key: 'session_reminder',
    description: 'Stage 6: heads-up shortly before a mentor session, to the student and the parent',
    text: 'Reminder: {{student_name}} has a mentor session with {{mentor_name}} at {{session_time}}. Please be ready!',
    email_subject: 'Mentor session coming up: {{student_name}}',
    email_body: 'Hi,\n\n{{student_name}} has a mentor session with {{mentor_name}} at {{session_time}}.\n\nPlease be ready a few minutes early.\n\nTeam Alcovia',
  },
  {
    key: 'session_missed',
    description: 'Stage 6: mentor session missed/pending — sent to student, parent and CRO',
    text: '{{student_name}}\'s mentor session was missed/not completed. {{detail}}',
    email_subject: 'Mentor session missed: {{student_name}}',
    email_body: 'Hi,\n\n{{student_name}}\'s mentor session was not completed.\n\n{{detail}}',
  },
];

export async function seedTemplates(q: Queryable) {
  for (const t of DEFAULT_TEMPLATES) {
    await q.query(
      `insert into templates(key, description, text, email_subject, email_body) values ($1,$2,$3,$4,$5)
       on conflict (key) do nothing`,
      [t.key, t.description, t.text, t.email_subject, t.email_body],
    );
  }
}

/** 72h -> "3 days", 24h -> "24 hours": what we tell the parent must always match the real token lifetime. */
export function humanTtl(ms: number): string {
  const h = Math.round(ms / 3600_000);
  return h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} hours`;
}

export function render(tpl: string, vars: Record<string, string | number | undefined>): string {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(vars[k] ?? ''));
}

export function unknownVars(tpl: string): string[] {
  const found = [...tpl.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
  return found.filter((v) => !(TEMPLATE_VARS as readonly string[]).includes(v));
}
