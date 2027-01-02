const countries = {
  IN: ['INR', /^(india|bengaluru|bangalore|hyderabad|mumbai|pune|chennai|delhi|new delhi|noida|gurugram|gurgaon|kolkata|kochi|pan india)$/],
  AE: ['AED', /^(uae|united arab emirates|dubai|abu dhabi|sharjah|ajman|fujairah|ras al khaimah|umm al quwain)$/],
  SA: ['SAR', /^(saudi arabia|ksa|riyadh|jeddah|dammam|khobar)$/],
  QA: ['QAR', /^(qatar|doha)$/],
  OM: ['OMR', /^(oman|muscat)$/],
  KW: ['KWD', /^(kuwait|kuwait city)$/],
  BH: ['BHD', /^(bahrain|manama)$/],
};

function countryOf(location = '') {
  const parts = location.toLowerCase().replace(/u\.a\.e\.?/g, 'uae').split(/[,(/|;)\n]| [–—-] /);
  const found = Object.keys(countries).filter(code => parts.some(part => countries[code][1].test(part.trim())));
  return found.length === 1 ? found[0] : undefined;
}

const number = value => /^\d+(?:\.\d+)?$/.test(String(value)) && Number.isFinite(Number(value)) ? String(value) : undefined;
const boolKeys = ['relocate', 'workAuthorized', 'needsSponsorship', 'workVisa'];

function candidateFrom(env) {
  let preferences;
  try {
    preferences = JSON.parse(env.COUNTRY_ANSWERS?.trim() || '{}');
    if (preferences?.constructor !== Object) throw Error();
    for (const [code, values] of Object.entries(preferences)) {
      if (!Object.hasOwn(countries, code) || values?.constructor !== Object) throw Error();
      for (const [key, value] of Object.entries(values)) {
        if (boolKeys.includes(key) && typeof value === 'boolean') continue;
        if (['currentMonthly', 'expectedMonthly'].includes(key) && typeof value === 'number' && value > 0) continue;
        throw Error();
      }
    }
  } catch {
    throw new Error('Invalid COUNTRY_ANSWERS. Check country codes, boolean settings and positive monthly amounts.');
  }
  const notice = /^(\d+)\s*(?:days?)?$/i.exec(env.NOTICE_PERIOD?.trim() || '');
  return {
    years: number(env.YEARS_EXPERIENCE),
    noticeDays: notice?.[1],
    location: env.LOCATION?.trim(),
    current: number(env.CURRENT_CTC),
    expected: number(env.EXPECTED_CTC),
    preferences,
  };
}

function normalize(text = '') {
  return text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/[?*:()_,.-]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(what is (?:your )?|your )/, '');
}

// Question wording must match a known meaning. Never infer one country fact from another.
function answerFor(question, candidate, country, type) {
  const q = normalize(question);
  const prefs = candidate.preferences[country] || {};
  if (/^(?:current )?notice period(?: in days| days)?$/.test(q)) {
    if (!candidate.noticeDays) return;
    return type === 'number' || q.endsWith('days') ? candidate.noticeDays : candidate.noticeDays + ' days';
  }
  if (/^(?:(?:total|professional|total professional|total work|work) experience(?: in years| years)?|years of (?:professional |work )?experience|how many years of (?:professional |work )?experience do you have)$/.test(q)) return candidate.years;
  if (q === 'current location') return candidate.location;
  if (q === 'current city') return candidate.location?.split(',')[0].trim();
  if (!country) return;
  const ctc = /^(current|expected) ctc(?: in)? (lpa|lakhs per annum|inr per annum)$/.exec(q);
  if (ctc && country === 'IN') {
    const value = candidate[ctc[1]];
    if (Number(value) > 0) return ctc[2] === 'inr per annum' ? String(Math.round(Number(value) * 100000)) : value;
    return;
  }
  const salary = /^(current|expected) (?:monthly salary(?: in)? ([a-z]{3})|salary(?: in)? ([a-z]{3}) per month|salary per month(?: in)? ([a-z]{3}))$/.exec(q);
  if (salary && salary.slice(2).find(Boolean)?.toUpperCase() === countries[country][0]) {
    return number(prefs[salary[1] + 'Monthly']);
  }
  const questions = {
    relocate: /^are you (?:willing|open) to relocate(?: to (.+))?$/,
    workAuthorized: /^are you (?:legally )?authori[sz]ed to work(?: in (.+))?$/,
    needsSponsorship: /^do you require (?:work )?visa sponsorship(?: in (.+))?$/,
    workVisa: /^do you (?:have|hold) a valid work visa(?: (?:for|in) (.+))?$/,
  };
  for (const [key, pattern] of Object.entries(questions)) {
    const match = pattern.exec(q);
    if (!match || typeof prefs[key] !== 'boolean') continue;
    if (match[1] && !countries[country][1].test(match[1])) continue;
    return prefs[key] ? 'Yes' : 'No';
  }
}

module.exports = { candidateFrom, countryOf, answerFor };
