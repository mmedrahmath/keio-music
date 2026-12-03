// Keio Music — Roman lyrics transliteration (original code).
// Converts Hindi (Devanagari), Tamil, Urdu (Arabic script), Telugu,
// Bengali and Punjabi (Gurmukhi) text to Roman script for sing-along.
// Pure logic: importable by Node tests without DOM.

const DEVANAGARI = {
  name: 'devanagari', virama: '\u094D', nukta: '\u093C', inherent: 'a', dropFinal: true, finalAnusvara: 'm',
  vowels: { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ॐ': 'om' },
  matras: { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॅ': 'e', 'ॉ': 'o' },
  consonants: { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'ळ': 'l' },
  nuktaBase: { 'ड': 'r', 'ढ': 'rh', 'क': 'q', 'ख': 'kh', 'ग': 'gh', 'ज': 'z', 'फ': 'f' },
  signs: { 'ं': 'n', 'ँ': 'n', 'ः': 'h' },
  specials: { 'ज्ञ': 'gy', 'क्ष': 'ksh', 'त्र': 'tr' },
  digits: '०१२३४५६७८९',
};

const BENGALI = {
  name: 'bengali', virama: '\u09CD', nukta: '\u09BC', inherent: 'o', dropFinal: true, finalAnusvara: 'ng',
  vowels: { 'অ': 'o', 'আ': 'a', 'ই': 'i', 'ঈ': 'ee', 'উ': 'u', 'ঊ': 'oo', 'ঋ': 'ri', 'এ': 'e', 'ঐ': 'oi', 'ও': 'o', 'ঔ': 'ou' },
  matras: { 'া': 'a', 'ি': 'i', 'ী': 'ee', 'ু': 'u', 'ূ': 'oo', 'ৃ': 'ri', 'ে': 'e', 'ৈ': 'oi', 'ো': 'o', 'ৌ': 'ou' },
  consonants: { 'ক': 'k', 'খ': 'kh', 'গ': 'g', 'ঘ': 'gh', 'ঙ': 'ng', 'চ': 'ch', 'ছ': 'chh', 'জ': 'j', 'ঝ': 'jh', 'ঞ': 'ny', 'ট': 't', 'ঠ': 'th', 'ড': 'd', 'ঢ': 'dh', 'ণ': 'n', 'ত': 't', 'থ': 'th', 'দ': 'd', 'ধ': 'dh', 'ন': 'n', 'প': 'p', 'ফ': 'ph', 'ব': 'b', 'ভ': 'bh', 'ম': 'm', 'য': 'y', 'র': 'r', 'ল': 'l', 'শ': 'sh', 'ষ': 'sh', 'স': 's', 'হ': 'h' },
  nuktaBase: { 'ড': 'r', 'ঢ': 'rh', 'য': 'y' },
  signs: { 'ং': 'ng', 'ঃ': 'h', 'ঁ': 'n' },
  specials: { 'ক্ষ': 'ksh', 'জ্ঞ': 'gy' },
  digits: '০১২৩৪৫৬৭৮৯',
};

const GURMUKHI = {
  name: 'gurmukhi', virama: '\u0A4D', nukta: '\u0A3C', inherent: 'a', dropFinal: true, finalAnusvara: 'n', addak: '\u0A71',
  vowels: { 'ਅ': 'a', 'ਆ': 'aa', 'ਇ': 'i', 'ਈ': 'ee', 'ਉ': 'u', 'ਊ': 'oo', 'ਏ': 'e', 'ਐ': 'ai', 'ਓ': 'o', 'ਔ': 'au' },
  matras: { 'ਾ': 'aa', 'ਿ': 'i', 'ੀ': 'ee', 'ੁ': 'u', 'ੂ': 'oo', 'ੇ': 'e', 'ੈ': 'ai', 'ੋ': 'o', 'ੌ': 'au' },
  consonants: { 'ਕ': 'k', 'ਖ': 'kh', 'ਗ': 'g', 'ਘ': 'gh', 'ਙ': 'ng', 'ਚ': 'ch', 'ਛ': 'chh', 'ਜ': 'j', 'ਝ': 'jh', 'ਞ': 'ny', 'ਟ': 't', 'ਠ': 'th', 'ਡ': 'd', 'ਢ': 'dh', 'ਣ': 'n', 'ਤ': 't', 'ਥ': 'th', 'ਦ': 'd', 'ਧ': 'dh', 'ਨ': 'n', 'ਪ': 'p', 'ਫ': 'ph', 'ਬ': 'b', 'ਭ': 'bh', 'ਮ': 'm', 'ਯ': 'y', 'ਰ': 'r', 'ਲ': 'l', 'ਵ': 'v', 'ਸ': 's', 'ਹ': 'h' },
  nuktaBase: { 'ਸ': 'sh', 'ਖ': 'kh', 'ਗ': 'gh', 'ਜ': 'z', 'ਫ': 'f', 'ਲ': 'l' },
  signs: { 'ਂ': 'n', 'ੰ': 'n', 'ਃ': 'h' },
  specials: {},
  digits: '੦੧੨੩੪੫੬੭੮੯',
};

const TELUGU = {
  name: 'telugu', virama: '\u0C4D', nukta: null, inherent: 'a', dropFinal: false, finalAnusvara: 'm',
  vowels: { 'అ': 'a', 'ఆ': 'aa', 'ఇ': 'i', 'ఈ': 'ee', 'ఉ': 'u', 'ఊ': 'oo', 'ఋ': 'ri', 'ఎ': 'e', 'ఏ': 'ee', 'ఐ': 'ai', 'ఒ': 'o', 'ఓ': 'oo', 'ఔ': 'au' },
  matras: { 'ా': 'aa', 'ి': 'i', 'ీ': 'ee', 'ు': 'u', 'ూ': 'oo', 'ృ': 'ri', 'ె': 'e', 'ే': 'ee', 'ై': 'ai', 'ొ': 'o', 'ో': 'oo', 'ౌ': 'au' },
  consonants: { 'క': 'k', 'ఖ': 'kh', 'గ': 'g', 'ఘ': 'gh', 'ఙ': 'ng', 'చ': 'ch', 'ఛ': 'chh', 'జ': 'j', 'ఝ': 'jh', 'ఞ': 'ny', 'ట': 't', 'ఠ': 'th', 'డ': 'd', 'ఢ': 'dh', 'ణ': 'n', 'త': 't', 'థ': 'th', 'ద': 'd', 'ధ': 'dh', 'న': 'n', 'ప': 'p', 'ఫ': 'ph', 'బ': 'b', 'భ': 'bh', 'మ': 'm', 'య': 'y', 'ర': 'r', 'ల': 'l', 'వ': 'v', 'శ': 'sh', 'ష': 'sh', 'స': 's', 'హ': 'h', 'ళ': 'l' },
  nuktaBase: {},
  signs: { 'ం': 'n', 'ః': 'h' },
  specials: { 'క్ష': 'ksh' },
  digits: '౦౧౨౩౪౫౬౭౮౯',
};

const TAMIL = {
  name: 'tamil', virama: '\u0BCD', nukta: null, inherent: 'a', dropFinal: true, finalAnusvara: 'n',
  vowels: { 'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo', 'எ': 'e', 'ஏ': 'ee', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'oo', 'ஔ': 'au', 'ஃ': 'h' },
  matras: { 'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo', 'ெ': 'e', 'ே': 'ee', 'ை': 'ai', 'ொ': 'o', 'ோ': 'oo', 'ௌ': 'au' },
  consonants: { 'க': 'k', 'ங': 'ng', 'ச': 'ch', 'ஞ': 'ny', 'ட': 't', 'ண': 'n', 'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r', 'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n', 'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h' },
  nuktaBase: {},
  signs: {},
  specials: { 'க்ஷ': 'ksh' },
  digits: '௦௧௨௩௪௫௬௭௮௯',
};

const INDIC_SCRIPTS = [DEVANAGARI, BENGALI, GURMUKHI, TELUGU, TAMIL];

function scriptOfChar(ch) {
  const c = ch.codePointAt(0);
  if (c >= 0x0900 && c <= 0x097f) return DEVANAGARI;
  if (c >= 0x0980 && c <= 0x09ff) return BENGALI;
  if (c >= 0x0a00 && c <= 0x0a7f) return GURMUKHI;
  if (c >= 0x0b80 && c <= 0x0bff) return TAMIL;
  if (c >= 0x0c00 && c <= 0x0c7f) return TELUGU;
  if ((c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0xfb50 && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfeff)) return 'urdu';
  return null;
}

export function detectScript(text) {
  for (const ch of String(text || '')) {
    const s = scriptOfChar(ch);
    if (s) return s === 'urdu' ? 'urdu' : s.name;
  }
  return 'latin';
}

function romanizeIndicWord(word, S) {
  const chars = [...word];
  let out = '';
  let syllables = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    // Two/three-char specials such as ज्ञ, क्ष (consonant + virama + consonant).
    let matchedSpecial = false;
    for (const [seq, val] of Object.entries(S.specials)) {
      const seqChars = [...seq];
      if (seqChars.every((c, k) => chars[i + k] === c)) {
        const after = chars[i + seqChars.length];
        if (after && S.matras[after]) { out += val + S.matras[after]; i += seqChars.length; }
        else if (after === S.virama) { out += val; i += seqChars.length; }
        else { out += val + (S.dropFinal && i + seqChars.length >= chars.length && syllables > 0 ? '' : S.inherent); i += seqChars.length - 1; }
        syllables++; matchedSpecial = true; break;
      }
    }
    if (matchedSpecial) continue;

    if (S.digits.includes(ch)) { out += String(S.digits.indexOf(ch)); continue; }
    if (S.vowels[ch]) {
      // Glide: an a-vowel right after an i/ee syllable reads with a y (pi + aa -> piyaar).
      const glide = /(i|ee)$/.test(out) && /^a/.test(S.vowels[ch]) ? 'y' : '';
      out += glide + S.vowels[ch]; syllables++; continue;
    }
    if (S.addak && ch === S.addak) {
      const next = chars[i + 1];
      if (next && S.consonants[next]) out += S.consonants[next];
      continue;
    }
    if (S.signs[ch]) {
      const isFinal = i === chars.length - 1;
      out += isFinal && S.finalAnusvara ? S.finalAnusvara : S.signs[ch];
      continue;
    }
    if (S.consonants[ch]) {
      let base = S.consonants[ch];
      // Tamil voicing: stops soften after a nasal + pulli (ன்ப -> nb, ங்க -> ng).
      if (S.name === 'tamil' && chars[i - 1] === S.virama && 'ஙஞணநமன'.includes(chars[i - 2] || '')) {
        base = { k: 'g', ch: 'j', t: 'd', th: 'd', p: 'b' }[base] || base;
      }
      let j = i + 1;
      if (S.nukta && chars[j] === S.nukta) { base = S.nuktaBase[ch] || base; j++; }
      const next = chars[j];
      if (next === S.virama) { out += base; i = j; syllables++; continue; }
      if (next && S.matras[next]) { out += base + S.matras[next]; i = j; syllables++; continue; }
      const isLast = j >= chars.length;
      out += base + (S.dropFinal && isLast && syllables > 0 ? '' : S.inherent);
      i = j - 1; syllables++; continue;
    }
    if (ch === S.virama || (S.nukta && ch === S.nukta)) continue;
    out += ch;
  }
  return out;
}

// ---- Urdu (Arabic script) ----
const URDU_WORDS = {
  'دل': 'dil', 'محبت': 'mohabbat', 'سلام': 'salaam', 'محمد': 'muhammad', 'عشق': 'ishq',
  'زندگی': 'zindagi', 'رات': 'raat', 'چاند': 'chaand', 'قمر': 'qamar', 'رشک': 'rashk',
  'میرے': 'mere', 'میرا': 'mera', 'تیرا': 'tera', 'ہے': 'hai', 'ہیں': 'hain', 'نہیں': 'nahin',
  'اور': 'aur', 'کا': 'ka', 'کی': 'ki', 'کے': 'ke', 'میں': 'mein', 'سے': 'se', 'کو': 'ko',
  'نے': 'ne', 'بھی': 'bhi', 'تو': 'tu', 'تم': 'tum', 'ہم': 'hum', 'وہ': 'woh', 'یہ': 'yeh',
  'کیا': 'kya', 'گیت': 'geet', 'نغمہ': 'naghma', 'آواز': 'aawaz', 'خواب': 'khwab',
  'دلبر': 'dilbar', 'جان': 'jaan', 'جاناں': 'jaanan', 'صنم': 'sanam', 'یار': 'yaar',
  'پیار': 'pyaar', 'وفا': 'wafa', 'درد': 'dard', 'غم': 'gham', 'خوشی': 'khushi',
  'آنکھ': 'aankh', 'آنکھیں': 'aankhein', 'لب': 'lab', 'زلف': 'zulf', 'حسن': 'husn',
  'خدا': 'khuda', 'دعا': 'dua', 'نور': 'noor', 'صبح': 'subah', 'شام': 'shaam',
  'دن': 'din', 'سال': 'saal', 'وقت': 'waqt', 'بات': 'baat', 'یاد': 'yaad',
  'ساتھ': 'saath', 'دور': 'door', 'پاس': 'paas', 'قریب': 'qareeb', 'محفل': 'mehfil',
  'ساقی': 'saaqi', 'شراب': 'sharaab', 'جام': 'jaam', 'مست': 'mast', 'دیوانہ': 'deewana',
  'عاشق': 'aashiq', 'نصیب': 'naseeb', 'قسمت': 'qismat', 'منزل': 'manzil', 'سفر': 'safar',
  'راہ': 'raah', 'چمن': 'chaman', 'گل': 'gul', 'بہار': 'bahaar', 'موسم': 'mausam',
  'بارش': 'baarish', 'بادل': 'baadal', 'ہوا': 'hawa', 'آگ': 'aag', 'پانی': 'paani',
  'آسمان': 'aasmaan', 'زمین': 'zameen', 'ستارہ': 'sitaara', 'چاندنی': 'chaandni',
  'سورج': 'sooraj', 'کتاب': 'kitaab', 'گانا': 'gaana', 'رشق': 'rashq',
};
const URDU_LETTERS = {
  'آ': 'aa', 'ب': 'b', 'پ': 'p', 'ت': 't', 'ٹ': 't', 'ث': 's', 'ج': 'j', 'چ': 'ch',
  'ح': 'h', 'خ': 'kh', 'د': 'd', 'ڈ': 'd', 'ذ': 'z', 'ر': 'r', 'ڑ': 'r', 'ز': 'z',
  'ژ': 'zh', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'z', 'ط': 't', 'ظ': 'z', 'غ': 'gh',
  'ف': 'f', 'ق': 'q', 'ک': 'k', 'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ں': 'n',
  'ہ': 'h', 'ھ': 'h', 'ة': 'h', 'ے': 'e', 'ئ': 'i', 'ؤ': 'o',
};
const URDU_MARKS = { 'ً': 'an', 'ٌ': 'un', 'ٍ': 'in', 'َ': 'a', 'ُ': 'u', 'ِ': 'i', 'ْ': '' };

function romanizeUrduWord(word) {
  const clean = word.replace(/[\u064B-\u0652\u0670]/g, '');
  if (URDU_WORDS[clean]) return URDU_WORDS[clean];
  const chars = [...word];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (URDU_MARKS[ch] !== undefined) { out += URDU_MARKS[ch]; continue; }
    if (ch === 'ّ') { // shadda: double previous consonant letter
      const m = out.match(/([bcdfghjklmnpqrstvwxz]+)$/);
      if (m) out += m[1].slice(-1);
      continue;
    }
    if (ch === 'ا') {
      const prevIsCons = i > 0 && (URDU_LETTERS[chars[i - 1]] !== undefined || 'ٹڈڑ'.includes(chars[i - 1]));
      const nextIsCons = i + 1 < chars.length && URDU_LETTERS[chars[i + 1]] !== undefined;
      out += prevIsCons && nextIsCons ? 'aa' : 'a';
      continue;
    }
    if (ch === 'و') { out += i === 0 ? 'w' : 'o'; continue; }
    if (ch === 'ی') { out += i === 0 ? 'y' : 'i'; continue; }
    if (ch === 'ع') { out += i === 0 ? 'a' : ''; continue; }
    if (ch === 'ء') continue;
    if (URDU_LETTERS[ch] !== undefined) { out += URDU_LETTERS[ch]; continue; }
    out += ch;
  }
  return out;
}

export function romanize(text) {
  if (!text) return '';
  return String(text).split(/(\s+)/).map((part) => {
    if (/^\s+$/.test(part) || !part) return part;
    const lead = part.match(/^[^\p{L}\p{M}\p{N}]*/u)?.[0] || '';
    const trail = part.match(/[^\p{L}\p{M}\p{N}]*$/u)?.[0] || '';
    const core = part.slice(lead.length, part.length - trail.length || undefined);
    if (!core) return part;
    const script = scriptOfChar([...core].find((c) => scriptOfChar(c)) || '');
    if (!script) return part;
    const roman = script === 'urdu' ? romanizeUrduWord(core) : romanizeIndicWord(core, script);
    return lead + roman + trail;
  }).join('');
}

export const romanizeHindi = (t) => romanize(t);
export const romanizeTamil = (t) => romanize(t);
export const romanizeUrdu = (t) => romanize(t);
export const romanizeTelugu = (t) => romanize(t);
export const romanizeBengali = (t) => romanize(t);
export const romanizePunjabi = (t) => romanize(t);
export { INDIC_SCRIPTS };
