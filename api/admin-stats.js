const { createClient } = require('@supabase/supabase-js');
const marketing = require('../lib/marketing-api');

function normaliseCourse(raw) {
  if (!raw) return null;
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9 &]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(bcomm?|b comm?|commerce|ck ?201)\b/.test(s))                    return 'Commerce (BCom) — CK201';
  if (/\b(bis|business info(rmation)?|ck ?104)\b/.test(s))                return 'Business Information Systems (BIS) — CK104';
  if (/\b(bfin|b ?sc ?finance|finance|ck ?203)\b/.test(s))                return 'Finance (BSc) — CK203';
  if (/\b(bacc|b ?acc(ounting)?|ck ?204)\b/.test(s))                      return 'Accounting (BAcc) — CK204';
  if (/global.{0,10}bus|bus.{0,10}econ|ck ??114/.test(s))                return 'Global Business (BBus) — CK114';
  if (/law.{0,6}(bus|business)|ck ?302/.test(s))                          return 'Law and Business — CK302';
  if (/\b(bcl|law)\b/.test(s))                                            return 'Law (BCL) — CK301';
  if (/comp.{0,6}sci|computer science|\bcs\b|ck ?401/.test(s))            return 'Computer Science (BSc) — CK401';
  if (/data.{0,6}(sci|analy)|ck ?413/.test(s))                           return 'Data Science & Analytics — CK413';
  if (/\b(mb|medicine|med)\b/.test(s))                                    return 'Medicine (MB) — CK701';
  if (/pharm/.test(s))                                                     return 'Pharmacy (MPharm) — CK702';
  if (/nurs/.test(s))                                                      return 'Nursing (BSc) — CK706';
  if (/civil.{0,6}eng|ck ?110/.test(s))                                   return 'Civil Engineering — CK110';
  if (/elec.{0,10}eng|ck ?111/.test(s))                                   return 'Electrical Engineering — CK111';
  if (/mech.{0,6}eng|ck ?112/.test(s))                                    return 'Mechanical Engineering — CK112';
  if (/chem.{0,6}(eng|process)|ck ?113/.test(s))                         return 'Chemical Engineering — CK113';
  if (/psycho/.test(s))                                                    return 'Psychology (BSc) — CK107';
  if (/\b(ba|arts)\b/.test(s) && !/business/.test(s))                     return 'Arts (BA) — CK101';
  if (/\bsci(ence)?\b/.test(s) && !/comp|data|info|computer/.test(s))     return 'Science (BSc)';
  // already canonical (from dropdown) — return as-is
  return raw.trim();
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { accessToken, action, email } = req.body || {};
  if (!accessToken) return res.status(401).json({ error: 'Not authenticated' });

  const sb = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const { data: { user }, error: authError } = await sb.auth.getUser(accessToken);
  if (authError || !user) return res.status(401).json({ error: 'Invalid session' });

  const owners = (process.env.OWNER_EMAILS || '').split(',').map(e => e.trim()).filter(Boolean);
  if (!owners.includes(user.email)) return res.status(403).json({ error: 'Not authorized' });

  // Marketing dashboard actions (/marketing) — owner check above applies.
  if (typeof action === 'string' && action.startsWith('mkt-')) {
    return marketing.handle(sb, res, user.email, req.body);
  }

  // Handle revoke action
  if (action === 'revoke') {
    if (!email) return res.status(400).json({ error: 'Missing email' });
    try {
      const { data: { users: allU }, error: luErr } = await sb.auth.admin.listUsers({ perPage: 10000 });
      if (luErr) throw new Error(`listUsers: ${luErr.message}`);
      const target = (allU || []).find(u => u.email === email);
      if (!target) return res.status(404).json({ error: `No user found with email ${email}` });
      const { error: upErr } = await sb.from('subscriptions').update({ is_active: false }).eq('id', target.id);
      if (upErr) throw new Error(`update: ${upErr.message}`);
      return res.status(200).json({ ok: true, revoked: email });
    } catch (err) {
      console.error('admin-revoke error:', err.message);
      return res.status(500).json({ error: err.message || 'Server error' });
    }
  }

  try {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);

    // All users (paginated — handles up to 10k)
    const { data: usersPage, error: listErr } = await sb.auth.admin.listUsers({ perPage: 10000 });
    if (listErr) throw new Error(`listUsers: ${listErr.message}`);
    const allUsers = ((usersPage && usersPage.users) || []).filter(u => u.email_confirmed_at);
    const totalUsers = allUsers.length;
    const weeklySignups = allUsers.filter(u => u.created_at > weekAgo).length;
    const todaySignups = allUsers.filter(u => new Date(u.created_at) >= todayStart).length;

    // Sign-up sources (last 7 days), grouped by source / campaign / content.
    // Counts every sign-up created this week, confirmed or not, so a post gets
    // credit even if the student hasn't clicked the email link yet.
    const signupSources = { since: weekAgo, total: 0, bySource: {}, rows: [] };
    {
      const srcGroups = {};
      ((usersPage && usersPage.users) || [])
        .filter(u => u.created_at > weekAgo)
        .forEach(u => {
          const s = (u.user_metadata && u.user_metadata.signup_source) || {};
          const source   = s.source || 'direct';
          const medium   = s.medium || null;
          const campaign = s.campaign || null;
          const content  = s.content || null;
          const key = [source, medium, campaign, content].join('|');
          if (!srcGroups[key]) srcGroups[key] = { source, medium, campaign, content, count: 0, confirmed: 0 };
          srcGroups[key].count++;
          if (u.email_confirmed_at) srcGroups[key].confirmed++;
          signupSources.bySource[source] = (signupSources.bySource[source] || 0) + 1;
          signupSources.total++;
        });
      signupSources.rows = Object.values(srcGroups).sort((a, b) => b.count - a.count);
    }

    // Recent sign-ups (newest first, last 30)
    const recentUsers = allUsers
      .slice()
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 30)
      .map(u => ({
        email: u.email,
        name: u.user_metadata?.full_name || [u.user_metadata?.first_name, u.user_metadata?.last_name].filter(Boolean).join(' ') || '',
        created_at: u.created_at,
        last_sign_in: u.last_sign_in_at,
      }));

    // All subscriptions for plan lookup
    const { data: allSubs } = await sb.from('subscriptions')
      .select('id, is_active, current_period_end, created_at');
    const proIdSet = new Set((allSubs || [])
      .filter(s => s.is_active && (!s.current_period_end || new Date(s.current_period_end) > new Date()))
      .map(s => s.id));
    const subCreatedAt = Object.fromEntries((allSubs || []).map(s => [s.id, s.created_at]));

    const ownerEmails = (process.env.OWNER_EMAILS || '').split(',').map(e => e.trim()).filter(Boolean);
    const proEmails = (process.env.PRO_EMAILS || '').split(',').map(e => e.trim()).filter(Boolean);

    // Full member list (newest first)
    const allMembers = allUsers
      .slice()
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map(u => ({
        email: u.email,
        name: u.user_metadata?.full_name || [u.user_metadata?.first_name, u.user_metadata?.last_name].filter(Boolean).join(' ') || '',
        course: u.user_metadata?.course || '',
        plan: ownerEmails.includes(u.email) ? 'Owner' : (proIdSet.has(u.id) || proEmails.includes(u.email)) ? 'Pro' : 'Free',
        created_at: u.created_at,
        last_sign_in: u.last_sign_in_at,
      }));

    // Most signed-up courses (normalised to handle old free-text entries)
    const courseCounts = {};
    allUsers.forEach(u => {
      const course = normaliseCourse(u.user_metadata?.course);
      if (course) courseCounts[course] = (courseCounts[course] || 0) + 1;
    });
    const topSignupCourses = Object.entries(courseCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([course, count]) => ({ course, count }));

    // Pro subscribers (subscriptions table + manually granted PRO_EMAILS)
    const proUsers = allUsers.filter(u => proIdSet.has(u.id) || proEmails.includes(u.email));
    const proCount = proUsers.length;

    // Year breakdown by UCC student number prefix
    const yearBreakdown = { year1: 0, year2: 0, year3: 0, year4: 0, finalYear: 0 };
    allUsers.forEach(u => {
      const email = u.email || '';
      if (!email.endsWith('@umail.ucc.ie')) return;
      const prefix = email.substring(0, 3);
      if      (prefix === '126') yearBreakdown.year1++;
      else if (prefix === '125') yearBreakdown.year2++;
      else if (prefix === '124') yearBreakdown.year3++;
      else if (prefix === '123') yearBreakdown.year4++;
      else                       yearBreakdown.finalYear++;
    });

    // Pro subscriber breakdown
    const proToday  = proUsers.filter(u => new Date(u.created_at) >= todayStart).length;
    const proWeekly = proUsers.filter(u => u.created_at > weekAgo).length;
    const proYearBreakdown = { year1: 0, year2: 0, year3: 0, year4: 0, finalYear: 0 };
    const proCourseCounts = {};
    proUsers.forEach(u => {
      const email = u.email || '';
      if (email.endsWith('@umail.ucc.ie')) {
        const prefix = email.substring(0, 3);
        if      (prefix === '126') proYearBreakdown.year1++;
        else if (prefix === '125') proYearBreakdown.year2++;
        else if (prefix === '124') proYearBreakdown.year3++;
        else if (prefix === '123') proYearBreakdown.year4++;
        else                       proYearBreakdown.finalYear++;
      }
      const course = normaliseCourse(u.user_metadata?.course);
      if (course) proCourseCounts[course] = (proCourseCounts[course] || 0) + 1;
    });
    const proTopCourses = Object.entries(proCourseCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([course, count]) => ({ course, count }));

    const proMemberList = proUsers
      .slice()
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map(u => {
        const email = u.email || '';
        const studentNumber = email.endsWith('@umail.ucc.ie') ? email.split('@')[0] : null;
        return {
          name: u.user_metadata?.full_name || [u.user_metadata?.first_name, u.user_metadata?.last_name].filter(Boolean).join(' ') || '',
          email,
          studentNumber,
          course: u.user_metadata?.course || '',
          joined: subCreatedAt[u.id] || u.created_at,
        };
      });

    const proStats = {
      total: proCount, today: proToday, weekly: proWeekly,
      yearBreakdown: proYearBreakdown, topCourses: proTopCourses,
      members: proMemberList,
    };

    // Most viewed courses — graceful if table doesn't exist
    let topCourses = [];
    try {
      const { data: views } = await sb.from('course_views')
        .select('course_id')
        .gt('created_at', weekAgo)
        .order('created_at', { ascending: false })
        .limit(2000);
      if (views && views.length > 0) {
        const counts = {};
        views.forEach(v => { counts[v.course_id] = (counts[v.course_id] || 0) + 1; });
        topCourses = Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([id, count]) => ({ id, count }));
      }
    } catch (_) {}

    // Quiz stats — graceful if table doesn't exist
    let quizStats = { total: 0, avgPct: 0 };
    try {
      const { data: attempts } = await sb.from('quiz_attempts')
        .select('pct')
        .gt('created_at', weekAgo);
      if (attempts && attempts.length > 0) {
        quizStats.total = attempts.length;
        quizStats.avgPct = Math.round(attempts.reduce((s, a) => s + (a.pct || 0), 0) / attempts.length);
      }
    } catch (_) {}

    return res.status(200).json({
      totalUsers,
      weeklySignups,
      todaySignups,
      signupSources,
      proCount: proCount || 0,
      freeCount: totalUsers - (proCount || 0),
      conversionRate: totalUsers > 0 ? ((proCount || 0) / totalUsers * 100).toFixed(1) : '0.0',
      topCourses,
      topSignupCourses,
      quizStats,
      recentUsers,
      allMembers,
      yearBreakdown,
      proStats,
    });

  } catch (err) {
    console.error('admin-stats error:', err.message);
    return res.status(500).json({ error: err.message || 'Server error' });
  }
};
