// CREATE — runs after RESEARCH on Monday.
// Writes ~5 video scripts and 2 carousels from this week's brief plus last
// week's results, runs the compliance check, and puts the posts in the
// approval queue (status pending_review, no media yet — Phase D renders it).
// Pieces that fail the check are saved as hidden drafts, never approvable.
//
// Usage: node jobs/create.js [--dry-run] [--force] [--brief=path/to/brief.json]
const fs = require('fs');
const path = require('path');
const { flags } = require('../lib/env');
const { campaign, dublinDate } = require('../lib/time');
const { currentSeason } = require('../lib/season');
const { plan } = require('../lib/variety');
const { postKey, trackedLink } = require('../lib/links');
const { askJson, costReport } = require('../lib/claude');
const { checkAll } = require('../lib/compliance');
const config = require('../config.json');

const prompt = f => fs.readFileSync(path.join(__dirname, '..', 'prompts', f), 'utf8');
const LINK = '{{LINK}}';
const briefArg = process.argv.find(a => a.startsWith('--brief='));

const SCENE = { type: 'object', additionalProperties: false, required: ['onscreen', 'voiceover', 'visual'], properties: { onscreen: { type: 'string' }, voiceover: { type: 'string' }, visual: { type: 'string', description: 'What the branded slide shows besides the text (icon, emoji, simple illustration idea, colour emphasis). No people.' } } };
const SLIDE = { type: 'object', additionalProperties: false, required: ['headline', 'body'], properties: { headline: { type: 'string' }, body: { type: 'string' } } };
const CHAR_NAMES = Object.keys(config.characters);
const LINE = { type: 'object', additionalProperties: false, required: ['speaker', 'line', 'scene', 'motion'], properties: {
  speaker: { type: 'string', enum: CHAR_NAMES },
  line: { type: 'string', description: 'What they say (max ~14 words, written for the ear).' },
  scene: { type: 'string', description: 'Cartoon scene for this line: what each character is doing, expressions, props. Same setting/time of day as the rest of the video. No readable text.' },
  motion: { type: 'string', description: 'Short animation note: gestures, expressions, small camera move.' },
} };
const CONTENT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['videos', 'dialogues', 'carousels'],
  properties: {
    dialogues: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'angle', 'hook', 'setting', 'lines', 'caption'], properties: {
      title: { type: 'string', description: 'Internal label, 2–5 words' },
      angle: { type: 'string' },
      hook: { type: 'string', description: 'Line 1, the hook' },
      setting: { type: 'string', description: 'ONE setting + time of day used for every line, e.g. "university library at night, warm desk lamps"' },
      lines: { type: 'array', items: LINE },
      caption: { type: 'string', description: `Caption incl. the literal placeholder ${LINK} and hashtags` },
    } } },
    videos: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'angle', 'hook', 'duration_seconds', 'scenes', 'caption'], properties: {
      title: { type: 'string', description: 'Internal label, 2–5 words' },
      angle: { type: 'string', description: 'Which brief question/date/learning this targets' },
      hook: { type: 'string', description: 'The first-2-seconds hook (same as scene 1 on-screen text or close to it)' },
      duration_seconds: { type: 'integer' },
      scenes: { type: 'array', items: SCENE },
      caption: { type: 'string', description: `Caption incl. the literal placeholder ${LINK} where the short link goes, and hashtags` },
    } } },
    carousels: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'angle', 'hook', 'slides', 'caption'], properties: {
      title: { type: 'string' }, angle: { type: 'string' }, hook: { type: 'string' },
      slides: { type: 'array', items: SLIDE },
      caption: { type: 'string', description: `Caption incl. the literal placeholder ${LINK} and hashtags` },
    } } },
  },
};

async function loadInputs(week) {
  if (briefArg) {
    const brief = JSON.parse(fs.readFileSync(briefArg.split('=')[1], 'utf8'));
    return { brief, learning: null, performance: [] };
  }
  const { db, signupsByPost } = require('../lib/db');
  const { data: briefs, error } = await db().from('mkt_briefs').select('*').order('created_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const brief = (briefs || [])[0];
  if (!brief) throw new Error('No brief found — run research first.');
  if (brief.week !== week) console.warn(`Latest brief is for ${brief.week}, not ${week}.`);
  const { data: learn } = await db().from('mkt_learnings').select('week, summary, ranking').order('created_at', { ascending: false }).limit(1);
  const since = new Date(Date.now() - 21 * 86400000).toISOString();
  const { data: pubs } = await db().from('mkt_posts').select('id, post_key, platform, format, hook, title').eq('status', 'published').gte('published_at', since);
  const { data: rejected } = await db().from('mkt_posts').select('hook, rejected_reason').eq('status', 'rejected').gte('updated_at', since).limit(20);
  const signups = await signupsByPost();
  const performance = (pubs || []).map(p => ({ key: p.post_key, platform: p.platform, format: p.format, hook: p.hook, signups: signups[p.post_key] || 0 }));
  return { brief, learning: (learn || [])[0] || null, performance, rejected: rejected || [] };
}

function scriptFor(piece) {
  if (piece.style === 'storybook' || piece.style === 'animated') {
    const lines = piece.lines.map(l => ({ speaker: l.speaker, line: withLink(l.line, 'study-uni dot ie'), scene: l.scene, motion: l.motion }));
    return {
      piece: piece.id, style: piece.style, angle: piece.angle, setting: piece.setting, lines,
      cast: piece.cast, format_id: piece.slot && piece.slot.format.id, topic: piece.slot && piece.slot.topic,
      // for the dashboard's "Script" view
      scenes: lines.map(l => ({ text: `${l.speaker}: ${l.line}`, onscreen: l.speaker, voiceover: l.line })),
    };
  }
  if (piece.format === 'video') {
    const sl = piece.slot || {};
    return { piece: piece.id, style: 'branded', duration_seconds: piece.duration_seconds, angle: piece.angle,
      format_id: sl.format && sl.format.id, badge: sl.format && sl.format.badge, topic: sl.topic, theme: sl.theme, narrator: sl.narrator,
      scenes: piece.scenes.map(s => ({ text: s.voiceover, voiceover: s.voiceover, onscreen: s.onscreen, visual: s.visual })) };
  }
  return { piece: piece.id, angle: piece.angle, topic: piece.slot && piece.slot.topic, slides: piece.slides.map(s => ({ title: s.headline, headline: s.headline, body: s.body })) };
}

// Well-covered modules (most courses, then most papers) for scripts to mention.
function popularModules(n = 120) {
  const idx = require('../lib/modules').buildIndex();
  return Object.entries(idx).filter(([, e]) => e.papers >= 3)
    .sort((a, b) => (b[1].courses.length - a[1].courses.length) || (b[1].papers - a[1].papers))
    .slice(0, n).map(([c, e]) => `${c} — ${e.name} — ${e.papers}`).join('\n');
}

const TOPUP = process.argv.includes('--topup');

// Formats/topics/settings used in the last 14 days (to rotate away from them).
async function recentVariety() {
  const out = { formats: new Set(), topics: new Set(), settings: new Set() };
  if (flags.dryRun && !process.env.SUPABASE_SERVICE_ROLE_KEY) return out;
  try {
    const { db } = require('../lib/db');
    const { data } = await db().from('mkt_posts').select('script').gte('created_at', new Date(Date.now() - 14 * 86400000).toISOString());
    for (const r of data || []) {
      const s = r.script || {};
      if (s.format_id) out.formats.add(s.format_id);
      if (s.topic) out.topics.add(s.topic);
      if (s.setting) out.settings.add(s.setting);
    }
  } catch (_) {}
  return out;
}

// Hooks/titles already queued or posted this week, so a top-up doesn't repeat them.
async function existingHooks(week) {
  if (flags.dryRun && !process.env.SUPABASE_SERVICE_ROLE_KEY) return [];
  try {
    const { db } = require('../lib/db');
    const { data } = await db().from('mkt_posts').select('title, hook').eq('week', week).neq('status', 'rejected');
    return [...new Set((data || []).map(r => `${r.title}: ${r.hook}`))].slice(0, 40);
  } catch (_) { return []; }
}

function withLink(text, short) { return String(text || '').split(LINK).join(short); }
// Turn any study-uni.ie/t/<code> (or https:// / www. variants) into plain study-uni.ie.
function plainSite(text) { return String(text || '').replace(/(https?:\/\/)?(www\.)?study-uni\.ie\/t\/[0-9a-z]+/gi, 'study-uni.ie'); }

async function main() {
  const week = campaign();
  console.log(`Create for ${week}${flags.dryRun ? ' (dry run)' : ''}`);

  // --topup: extra mid-week batch, only in a season that has one (exam season).
  const season = currentSeason();
  if (TOPUP && !(season && season.topUp)) { console.log('No top-up in the current season — nothing to do.'); return; }

  if (!flags.dryRun) {
    const { db } = require('../lib/db');
    if (TOPUP) {
      const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
      const { data: today } = await db().from('mkt_posts').select('script').eq('week', week).gte('created_at', dayStart.toISOString());
      if ((today || []).some(r => r.script && r.script.batch === 'topup') && !flags.force) { console.log('A top-up batch was already made today.'); return; }
    } else {
      const { count } = await db().from('mkt_posts').select('id', { count: 'exact', head: true }).eq('week', week).eq('is_demo', false);
      if (count && !flags.force) { console.log(`${count} posts already exist for ${week} — use --force to add more.`); return; }
    }
  }

  const inputs = await loadInputs(week);
  // Mix: season plan (exam season / Christmas) wins; otherwise Sunday's learned mix.
  const learnedMix = inputs.learning && inputs.learning.ranking && inputs.learning.ranking.mix;
  const seasonMix = season && (TOPUP ? season.topUp.mix : season.mix);
  const mix = Object.assign({}, config.mix, seasonMix || learnedMix || {});
  const videoPlatforms = (TOPUP && season.topUp.videoPlatforms) || config.videoPlatforms;
  console.log(`Mix${TOPUP ? ' (top-up)' : ''}: ${mix.brandedVideos} branded, ${mix.storybookVideos} cartoon, ${mix.animatedVideos} animated, ${mix.carousels} carousels → ${videoPlatforms.join(' + ')}` +
    (seasonMix ? ` (${season.name})` : learnedMix ? " (from last Sunday's results)" : ' (default)'));
  const alreadyThisWeek = await existingHooks(week);
  const nV = mix.brandedVideos, nD = mix.storybookVideos + mix.animatedVideos, nC = mix.carousels;
  const cast = Object.entries(config.casts).map(([k, c]) => `${c.members.join(' & ')}: ${c.note}\n` + c.members.map(m => `  - ${config.characters[m].look}`).join('\n')).join('\n');

  // Variety: every slot gets its own format, topic, look/voice (branded) or
  // cast/setting (dialogue), avoiding what was used in the last two weeks.
  const recent = await recentVariety();
  const seed = Math.floor(Date.now() / 86400000) * 31 + (TOPUP ? 97 : 0);
  const slots = plan({ branded: nV, dialogues: nD, carousels: nC, casts: config.casts, recent, seed });
  const slotText = [
    ...slots.branded.map((s, i) => `videos[${i}] — FORMAT "${s.format.badge}": ${s.format.how} TOPIC: ${s.topic}.`),
    ...slots.dialogues.map((s, i) => `dialogues[${i}] — CAST: ${config.casts[s.cast].members.join(' & ')}. FORMAT: ${s.format.how} TOPIC: ${s.topic}. SETTING (use exactly): ${s.setting}.${i < mix.animatedVideos ? ' This one is ANIMATED: build in big physical moments (gestures, reactions, a kick, a trip).' : ''}`),
    ...slots.carousels.map((s, i) => `carousels[${i}] — TOPIC: ${s.topic}.`),
  ].join('\n');

  const content = await askJson({
    system: prompt('brand.md') + '\n\n' + prompt('create.md'),
    schema: CONTENT_SCHEMA,
    effort: 'high',
    maxTokens: 32000,
    prompt: [
      `Week ${week}. Today (Irish time): ${dublinDate()}.`,
      `Write exactly ${nV} BRANDED videos (in "videos"), ${nD} DIALOGUE videos (in "dialogues"), and ${nC} carousels, in this order. Wherever the link should appear (branded final scene, carousel last slide, every caption), write the literal placeholder ${LINK}. Dialogue lines never contain the placeholder; they say "study-uni dot ie".`,
      `EACH SLOT HAS AN ASSIGNED FORMAT, TOPIC (and cast/setting for dialogues). Follow them exactly — they exist so the week has real variety:\n${slotText}`,
      'VARIETY RULES: no two posts share a hook structure or opening words; "finding papers / broken group-chat links" may be the main idea of at most ONE post; vary the call to action wording (not always "free with your UCC email"); vary emotional tone (funny, calm, urgent, wholesome, cheeky).',
      `Casts (keep their look exactly; you only describe actions/expressions; speakers must be the slot's cast):\n${cast}`,
      season ? `Season: ${season.name}. ${season.note}` : '',
      alreadyThisWeek.length ? `Already made this week — do NOT repeat these angles or hooks:\n${alreadyThisWeek.map(h => '- ' + h).join('\n')}` : '',
      `If you name a module, use ONLY a code from this list (modules that really have past papers on study-uni.ie: code — name — number of papers). Never invent or guess module codes:\n${popularModules()}`,
      `<brief>\n${JSON.stringify({ summary: inputs.brief.summary, questions: inputs.brief.questions, pain_points: inputs.brief.pain_points, exam_dates: inputs.brief.exam_dates, angles: inputs.brief.angles, engagement: inputs.brief.engagement })}\n</brief>`,
      `<learnings>\n${inputs.learning ? inputs.learning.summary : 'No results yet — this is an early week. Test a variety of hooks and formats.'}\n</learnings>`,
      `<performance>\n${JSON.stringify(inputs.performance || [])}\nRecently rejected by the founder (avoid repeating): ${JSON.stringify(inputs.rejected || [])}\n</performance>`,
    ].join('\n\n'),
  });

  // Dialogues go through the same checks; their lines are shown to the
  // reviewer as scenes (onscreen = speaker, voiceover = line, visual = scene).
  const dialogues = content.dialogues.slice(0, nD).map((d, i) => ({
    id: `${TOPUP ? 'tu-' : ''}d${i + 1}`, format: 'video', style: i < mix.animatedVideos ? 'animated' : 'storybook',
    slot: slots.dialogues[i], cast: slots.dialogues[i].cast,
    title: d.title, angle: d.angle, hook: d.hook, setting: slots.dialogues[i].setting || d.setting, caption: d.caption,
    motions: d.lines.map(l => l.motion),
    scenes: d.lines.map(l => ({ onscreen: l.speaker, voiceover: l.line, visual: l.scene })),
  }));
  let pieces = [
    ...content.videos.slice(0, nV).map((v, i) => Object.assign(v, { id: `${TOPUP ? 'tu-' : ''}v${i + 1}`, format: 'video', style: 'branded', slot: slots.branded[i] })),
    ...dialogues,
    ...content.carousels.slice(0, nC).map((c, i) => Object.assign(c, { id: `${TOPUP ? 'tu-' : ''}c${i + 1}`, format: 'carousel', slot: slots.carousels[i] })),
  ];
  pieces = await checkAll(pieces, {
    dates: inputs.brief.exam_dates || [],
    ownerBrief: 'Approved casts: Abbey & Harry, and High Kick Kev & Sarah (created by the founder; Kev\'s over-the-top coach persona, catchphrases, high kicks and introducing himself as "High Kick Kev" are approved). Each post has an assigned format (myth vs fact, quiz, POV, ranking, etc.) chosen for variety — judge the script within its format.',
  });
  // Turn reviewed dialogue scenes back into lines.
  for (const p of pieces) {
    if (p.style !== 'animated' && p.style !== 'storybook') continue;
    const members = config.casts[p.cast].members;
    p.lines = p.scenes.map((s, i) => ({
      speaker: members.includes(s.onscreen) ? s.onscreen : members[i % members.length],
      line: s.voiceover, scene: s.visual, motion: p.motions[i] || p.motions[p.motions.length - 1] || 'subtle natural motion',
    }));
  }

  // One post row per platform per piece, each with its own tracked link.
  const counters = { tiktok: 0, instagram: 0 };
  const now = new Date();
  if (!flags.dryRun) { // --force re-runs continue numbering instead of clashing
    const { db } = require('../lib/db');
    const { data: existing } = await db().from('mkt_posts').select('post_key, platform').eq('week', week);
    for (const e of existing || []) {
      const n = parseInt(String(e.post_key).replace(/^.*[ti]/, ''), 10);
      if (counters[e.platform] != null && n > counters[e.platform]) counters[e.platform] = n;
    }
  }
  const rows = [];
  for (const p of pieces) {
    const platforms = p.format === 'video' ? videoPlatforms : config.carouselPlatforms;
    for (const platform of platforms) {
      const key = postKey(now, platform, ++counters[platform]);
      // Everything public says plain "study-uni.ie" (owner's choice). Per-post
      // tracking stays in post.link (full UTM URL) for anywhere clickable.
      const SITE_TEXT = 'study-uni.ie';
      const fill = s => withLink(s, SITE_TEXT);
      const script = Object.assign(scriptFor(p), { batch: TOPUP ? 'topup' : 'weekly' });
      if (script.scenes) script.scenes.forEach(s => { s.onscreen = fill(s.onscreen); s.voiceover = withLink(s.voiceover, 'study-uni dot ie'); s.text = s.voiceover; });
      if (script.slides) script.slides.forEach(s => { s.title = fill(s.title); s.headline = fill(s.headline); s.body = fill(s.body); });
      let caption = plainSite(fill(p.caption)).trim();
      if (!/study-uni\.ie/i.test(caption)) caption += `\n\n📚 ${SITE_TEXT}`;
      const aiLabel = p.format === 'video'; // AI voice / AI cartoon → disclose
      if (aiLabel) caption += p.style === 'branded' ? '\n\n(AI voiceover)' : '\n\n(AI-generated video)';
      rows.push({
        post_key: key, week, platform, format: p.format,
        status: p.compliance.passed ? 'pending_review' : 'draft',
        title: p.title, hook: fill(p.hook), script, caption,
        link: trackedLink(platform, week, key),
        media: [], ai_label: aiLabel, compliance: p.compliance,
      });
    }
  }

  const passed = rows.filter(r => r.status === 'pending_review').length;
  console.log(`${pieces.length} pieces → ${rows.length} posts (${passed} to queue, ${rows.length - passed} held back by the rules check)`);

  if (flags.dryRun) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    const { db, audit } = require('../lib/db');
    const { error } = await db().from('mkt_posts').insert(rows);
    if (error) throw new Error(error.message);
    await audit('job:create', 'drafts_created', null, { week, posts: rows.length, queued: passed });
    console.log('Saved to the approval queue.');
  }
  console.log(costReport());
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { main };
