// Variety planner: gives every video slot its own FORMAT, TOPIC, look and
// voice before any script is written, so a week's posts don't all come out
// as "problem → do a timed past paper → study-uni.ie".
// Formats/topics used in the last two weeks are avoided where possible.

const BRANDED_FORMATS = [
  { id: 'myth_fact', badge: 'MYTH vs FACT', how: 'Alternate MYTH: … / FACT: … scenes (2–3 myths about revising or exams), then the CTA.' },
  { id: 'quiz', badge: 'QUICK QUIZ', how: 'Ask the viewer a multiple-choice question about revising (A/B/C on screen), pause beat, reveal the answer with a one-line why, then CTA. Not a real exam question.' },
  { id: 'countdown', badge: '3 THINGS', how: 'A numbered countdown: "3 things to do…", one per scene with the number on screen, best last.' },
  { id: 'pov', badge: 'POV', how: 'A relatable POV mini-story told in second person ("POV: you open the paper and…"), with a twist and a payoff.' },
  { id: 'ranking', badge: 'RANKED', how: 'Rank 4 revision habits from worst to best, one per scene, with a funny verdict each; best = something Study-Uni helps with.' },
  { id: 'nobody_tells', badge: 'NOBODY TELLS YOU', how: '"Things nobody tells you about…" — 3 surprising, true, useful points.' },
  { id: 'this_vs_that', badge: 'THIS vs THAT', how: 'Compare two versions side by side, e.g. "the night before: panic version vs smart version", alternating scenes.' },
  { id: 'red_green', badge: 'RED FLAG / GREEN FLAG', how: 'Revision red flags vs green flags, alternating, light humour.' },
  { id: 'if_tomorrow', badge: 'EXAM TOMORROW?', how: 'Direct, urgent "if your exam is tomorrow, watch this" with 3 calm, practical steps.' },
  { id: 'unpopular', badge: 'UNPOPULAR OPINION', how: 'Open with a spicy but harmless unpopular opinion about studying, defend it in 2–3 scenes, land on the useful point.' },
  { id: 'checklist', badge: 'CHECKLIST', how: 'An exam-day or night-before checklist, ticking items off scene by scene.' },
  { id: 'storytime', badge: 'STORYTIME', how: 'A short, funny first-person-plural student storytime ("we\'ve all been there…") with a moral at the end.' },
];

const DIALOGUE_FORMATS = [
  { id: 'role_reversal', how: 'Role reversal: the usually-calm one is panicking and the other gives the advice.' },
  { id: 'quiz_each_other', how: 'They quiz each other with a revision question; one gets it hilariously wrong, then they fix their method.' },
  { id: 'corridor', how: 'Straight after an exam in the corridor: post-mortem, one is spiralling, the other reframes it and points to the next paper.' },
  { id: 'group_study_fail', how: 'A "group study" that turns into chatting; one of them rescues it with a simple plan.' },
  { id: 'mentor', how: 'Mentor/coach energy: one gives a short, memorable rule with a running gag.' },
  { id: 'misunderstanding', how: 'Comedy misunderstanding (e.g. "past paper" taken literally), resolved with the real tip.' },
  { id: 'deadline', how: 'Race against the clock: a timer on screen, rapid back-and-forth, satisfying finish.' },
  { id: 'problem_tip', how: 'Classic: one has a problem, the other has the tip.' },
];

const TOPICS = [
  'finding past papers for your modules',
  'doing a paper timed under exam conditions',
  'checking your work against marking schemes (Pro)',
  'quick MCQ practice between sessions (Pro)',
  'exam-day logistics (venue, ID, what to bring, getting there early)',
  'sleep, breaks and not burning out',
  'first-year nerves about their first college exams',
  'a specific well-covered module (pick one from the module list)',
  'what to do straight after an exam / between exams',
  'procrastination and actually starting',
  'studying with friends without wasting the day',
  'the night before an exam',
  'picking which paper or topic to do first',
  'spaced repetition: coming back to weak topics',
];

const BRANDED_THEMES = ['navy', 'light', 'blue', 'alert'];
const NARRATORS = [
  { voiceId: 'JBFqnCBsd6RMkjVDRZzb', voiceName: 'George' },
  { voiceId: 'pFZP5JQG7iQjIQuC4Bku', voiceName: 'Lily' },
  { voiceId: 'IKne3meq5aSn9XLyUdCD', voiceName: 'Charlie' },
  { voiceId: 'Xb7hH8MSUJpSbSDYk0k2', voiceName: 'Alice' },
  { voiceId: 'XrExE9yKIg1WjnnlVkGX', voiceName: 'Matilda' },
];
const SETTINGS = [
  'university library at night, warm desk lamps',
  'student kitchen in the evening, mugs and a kettle',
  'stone steps outside the library on a crisp winter afternoon',
  'exam hall corridor with plain doors and a noticeboard (nothing readable)',
  'cosy student house living room, fairy lights, laptop on a sofa',
  'campus café in the morning, big windows, plain mugs',
  'bus stop on a rainy grey morning',
  'empty lecture hall with tiered seats, afternoon light',
  'park path by a river in cold winter sun',
];

function shuffle(a, seed) {
  const arr = a.slice(); let s = seed >>> 0 || 1;
  for (let i = arr.length - 1; i > 0; i--) { s = (s * 1664525 + 1013904223) >>> 0; const j = s % (i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
// Fresh first (not used recently), then the rest.
function pick(list, n, recent, seed, keyOf = x => x.id || x) {
  const fresh = shuffle(list.filter(x => !recent.has(keyOf(x))), seed);
  const used = shuffle(list.filter(x => recent.has(keyOf(x))), seed + 7);
  const pool = fresh.concat(used), out = [];
  for (let i = 0; i < n; i++) out.push(pool[i % pool.length]);
  return out;
}

// recent = { formats:Set, topics:Set, settings:Set }
function plan({ branded, dialogues, carousels, casts, recent, seed }) {
  const r = recent || { formats: new Set(), topics: new Set(), settings: new Set() };
  const bFormats = pick(BRANDED_FORMATS, branded, r.formats, seed);
  const dFormats = pick(DIALOGUE_FORMATS, dialogues, r.formats, seed + 1);
  const topics = pick(TOPICS, branded + dialogues + carousels, r.topics, seed + 2, x => x);
  const settings = pick(SETTINGS, dialogues, r.settings, seed + 3, x => x);
  const castNames = Object.keys(casts);
  let t = 0;
  return {
    branded: bFormats.map((f, i) => ({ format: f, topic: topics[t++], theme: BRANDED_THEMES[(seed + i) % BRANDED_THEMES.length], narrator: NARRATORS[(seed + i) % NARRATORS.length] })),
    dialogues: dFormats.map((f, i) => ({ format: f, topic: topics[t++], setting: settings[i], cast: castNames[(seed + i) % castNames.length] })),
    carousels: Array.from({ length: carousels }, () => ({ topic: topics[t++] })),
  };
}

module.exports = { plan, BRANDED_FORMATS, DIALOGUE_FORMATS, TOPICS, SETTINGS, NARRATORS };
