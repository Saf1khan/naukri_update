const { createHash } = require('node:crypto');

const aliases = {
  'node.js': 'nodejs', 'node js': 'nodejs', 'next.js': 'nextjs', 'next js': 'nextjs',
  'react.js': 'react', reactjs: 'react', 'react js': 'react', js: 'javascript',
  'vue.js': 'vue', vuejs: 'vue', postgres: 'postgresql', 'mongo db': 'mongodb',
  'google cloud platform': 'gcp', 'google cloud': 'gcp', 'amazon web services': 'aws',
  'machine learning': 'ml', 'artificial intelligence': 'ai', 'generative ai': 'genai',
  'asp.net': 'dotnet', '.net': 'dotnet', 'c#': 'csharp', 'c++': 'cpp',
};
const catalog = ('javascript typescript python react nodejs nextjs fastapi mongodb postgresql docker gcp aws azure java spring angular vue php laravel django flask kotlin ruby rails flutter swift wordpress salesforce sap dotnet csharp cpp mysql redis graphql express kubernetes terraform spark scala llm ml genai rag tensorflow pytorch pandas odoo liferay strapi').split(' ');
const normalize = text => (text || '').toLowerCase().trim().replace(/\s+/g, ' ');
const escape = text => text.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const canonical = word => Object.hasOwn(aliases, word) ? aliases[word] : word;
const excluded = /\b(senior|sr|lead|staff|principal|architect|manager|director|head|chief|vp|cto|intern|internship|sales|marketing|recruiter|recruitment|hr|trainer|faculty|support|administrator|testing|tester|qa|civil|electrical|mechanical|construction|hardware|business development|seo|bpo|helpdesk|designer)\b/i;
const target = /\b(full[ -]?stack|front[ -]?end|back[ -]?end|mern|software|sde|web|programmer|ai|ml|genai|machine learning|artificial intelligence|llm|data scientist|data engineer|devops|cloud|mobile app|developer)\b/i;

function experience(text, prose = false) {
  const ranges = [];
  const pattern = /\b(?:(up to|at most|max(?:imum)?)\s+)?(\d+(?:\.\d+)?)\s*\+?(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(years?|yrs?|months?|mos?)\b/gi;
  for (const m of (text || '').matchAll(pattern)) {
    if (prose) {
      const context = text.slice(Math.max(0, m.index - 45), m.index + m[0].length + 55);
      if (!/\b(experience|exp|minimum|required|must have|at least|hands.on|proficiency)\b/i.test(context)) continue;
    }
    const factor = /^mo/i.test(m[4]) ? 12 : 1;
    const min = m[1] ? 0 : Number(m[2]) / factor;
    const max = m[3] ? Number(m[3]) / factor : m[1] ? Number(m[2]) / factor : null;
    ranges.push({ min, max });
  }
  return ranges;
}

function ageHours(text) {
  if (/just now|today|few hours/i.test(text)) return 0;
  if (/yesterday/i.test(text)) return 24;
  const match = /(\d+)\+?\s*(min|hour|hr|day|week|month|mo|h\b|d\b)/i.exec(text || '');
  if (!match) return null;
  const unit = match[2].toLowerCase();
  return Number(match[1]) * (unit.startsWith('min') ? 1/60 : unit.startsWith('mo') ? 720 :
    unit.startsWith('w') ? 168 : unit.startsWith('d') ? 24 : 1);
}

const places = {
  bangalore: 'bengaluru|bangalore', bengaluru: 'bengaluru|bangalore',
  uae: 'uae|united arab emirates|dubai|abu dhabi|sharjah|ajman|ras al khaimah|fujairah|umm al quwain',
  'saudi arabia': 'saudi arabia|ksa|riyadh|jeddah|dammam|khobar',
  qatar: 'qatar|doha', oman: 'oman|muscat', bahrain: 'bahrain|manama',
  remote: 'remote|work from home|wfh',
};
function locationFit(location, locations) {
  if (!location) return 0;
  for (const loc of locations) {
    if (/^(pan india|india|all)$/.test(loc)) continue;
    if (new RegExp('\\b(' + (places[loc] || escape(loc)) + ')\\b', 'i').test(location)) return 10;
  }
  if (locations.includes('all')) return 7;
  if (locations.some(l => /^(pan india|india)$/.test(l)) &&
      /\b(india|mumbai|pune|delhi|noida|gurgaon|gurugram|chennai|kolkata|kochi|ahmedabad|jaipur|indore|chandigarh|coimbatore|mysore|mysuru|mangalore|udupi|manipal|bangalore|bengaluru|hyderabad|kerala|karnataka)\b/i.test(location)) return 7;
  return 0;
}

function createMatcher({ years, skills, locations, maxRequired, records = [] }) {
  if (!/^\d+(?:\.\d+)?$/.test(String(years)) || Number(years) > 80 ||
      !Number.isFinite(maxRequired) || maxRequired < 0) throw new Error('Check YEARS_EXPERIENCE and EXP_FILTER_MAX');
  years = Number(years);
  const known = new Set((skills || '').split(/[,;|]/).map(normalize).filter(Boolean).map(canonical));
  if (!known.size || !locations.length) throw new Error('Matching requires SKILLS and search locations');
  const terms = [...new Set([...catalog, ...known, ...Object.keys(aliases), ...Object.values(aliases)])].sort((a,b) => b.length - a.length);
  const tokens = new RegExp('(?<![a-z0-9])(' + terms.map(escape).join('|') + ')(?![a-z0-9])', 'gi');
  function detect(text) {
    return [...new Set((normalize(text).match(tokens) || []).map(canonical))];
  }
  const allowed = locations.map(normalize);
  const duplicates = new Set(records.filter(r => ['pending_verification','applied','already_applied'].includes(r.status))
    .map(r => r.match?.fingerprint).filter(Boolean));

  function constraints(job, description = '', detail = '') {
    const url = job.href.split(/[?#]/)[0].match(/-(\d+)-to-(\d+)-years?\b/i);
    const ranges = [...experience(job.expText), ...experience(job.title), ...experience(detail), ...experience(description, true)];
    if (url) ranges.push({ min: Number(url[1]), max: Number(url[2]) });
    const min = Math.max(0, ...ranges.map(r => r.min));
    const max = Math.min(Infinity, ...ranges.map(r => r.max ?? Infinity));
    const titleSkills = detect(job.title);
    let reason;
    if (!job.title || excluded.test(job.title) || !(target.test(job.title) || titleSkills.some(s => known.has(s)))) reason = 'unrelated_title';
    else if (min > max) reason = 'conflicting_experience';
    else if (min > Math.min(years, maxRequired) || years > max) reason = 'experience_mismatch';
    return { min: ranges.length ? min : null, max: Number.isFinite(max) ? max : null, titleSkills, reason };
  }

  function rank(jobs) {
    return jobs.filter(job => {
      const { reason } = constraints(job);
      return !reason || reason === 'conflicting_experience';
    })
      .sort((a,b) => (ageHours(a.posted) ?? Infinity) - (ageHours(b.posted) ?? Infinity));
  }

  function assess(job, { description = '', detail = '', location = '', posted = '', title = '' }) {
    const actual = { ...job, title: [job.title, title].join(' ').trim() };
    const { min, max, titleSkills, reason } = constraints(actual, description, detail);
    const skills = detect(actual.title + ' ' + description);
    const matched = skills.filter(s => known.has(s));
    const missing = skills.filter(s => !known.has(s));
    const hours = ageHours(posted) ?? ageHours(job.posted);
    const place = locationFit(location || job.location, allowed);
    const titleFit = titleSkills.some(s => known.has(s)) || /\b(mern|full[ -]?stack|front[ -]?end|back[ -]?end)\b/i.test(actual.title);
    const score = Math.round(45 * matched.length / Math.max(1, skills.length)) +
      (min !== null && !reason ? 25 : 0) + (titleFit ? 15 : 10) + place +
      (hours === null ? 0 : hours <= 24 ? 5 : hours <= 72 ? 3 : hours <= 168 ? 1 : 0);
    const match = { score, min, max, matched, missing, hours };
    if (job.company && job.location && description) {
      match.fingerprint = createHash('sha256').update([job.company, job.title, job.location, description]
        .map(normalize).join('|')).digest('hex');
    }
    const decision = (status, reason) => ({ status, reason, match });
    if (reason === 'conflicting_experience') return decision('review', reason);
    if (reason) return decision('skipped', reason);
    if (duplicates.has(match.fingerprint)) return decision('skipped', 'duplicate_listing');
    if (min === null) return decision('review', 'experience_unknown');
    if (!description.trim()) return decision('review', 'description_missing');
    if (!place) return decision('review', 'location_unverified');
    if (score < 70) return decision('skipped', 'low_match');
    if (titleSkills.some(s => !known.has(s))) return decision('review', 'title_skill_gap');
    if (!detect(description).some(s => known.has(s))) return decision('review', 'skills_unverified');
    const mandatoryGap = description.split(/[\n;]|[.!?]\s/).some(line =>
      /\b(mandatory|required|must[ -]have|essential)\b/i.test(line) && detect(line).some(s => !known.has(s)));
    if (mandatoryGap) return decision('review', 'required_skill_gap');
    if (score < 85) return decision('review', 'partial_match');
    return decision('eligible', 'strong_match');
  }

  return { rank, assess, remember(match) { if (match?.fingerprint) duplicates.add(match.fingerprint); } };
}

module.exports = { createMatcher, experience, ageHours };
