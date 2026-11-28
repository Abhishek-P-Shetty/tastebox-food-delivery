// TasteBox food pictures.
//
// Every dish gets a small illustration drawn in SVG, chosen from the dish name and category.
// Restaurants can also paste a photo link (https) when they add a dish; that photo is shown instead.

const W = 200;
const H = 150;

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed) {
  let s = seed || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const shadow = (cx = 100, cy = 134, rx = 62) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="7" fill="#000" opacity=".12"/>`;
const bowl = (inner, rim = '#ffffff') =>
  `${shadow()}<circle cx="100" cy="74" r="58" fill="${rim}"/><circle cx="100" cy="74" r="58" fill="none" stroke="#000" stroke-opacity=".08" stroke-width="2"/><circle cx="100" cy="74" r="50" fill="${inner}"/>`;

function scatter(r, count, make) {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 44;
    out += make(100 + Math.cos(a) * d, 74 + Math.sin(a) * d, r, i);
  }
  return out;
}

const KINDS = {
  pizza(r) {
    let t = `${shadow()}<circle cx="100" cy="74" r="58" fill="#e2a64d"/><circle cx="100" cy="74" r="50" fill="#d7452b"/><circle cx="100" cy="74" r="46" fill="#f6d36b"/>`;
    t += scatter(r, 9, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8" fill="#b3261e"/><circle cx="${(x - 2).toFixed(1)}" cy="${(y - 2).toFixed(1)}" r="2" fill="#d9534a" opacity=".7"/>`);
    t += scatter(r, 8, (x, y, rr) => `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="5" ry="2.6" fill="#2f8f3a" transform="rotate(${Math.floor(rr() * 180)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`);
    t += '<g stroke="#a56a24" stroke-width="1.6" opacity=".55"><path d="M100 28V120M60 51L140 97M60 97L140 51"/></g>';
    return t;
  },
  burger() {
    return `${shadow(100, 136, 58)}
      <path d="M44 96h112a8 8 0 010 14H44a8 8 0 010-14z" fill="#e0a24a"/>
      <rect x="40" y="86" width="120" height="14" rx="7" fill="#5a2d17"/>
      <path d="M38 80h124l-8 8H46z" fill="#f4c542"/>
      <path d="M40 72c10 8 18-6 28 2s18-6 28 2 18-6 28 2 18-6 28 2" fill="none" stroke="#4aa243" stroke-width="9" stroke-linecap="round"/>
      <rect x="46" y="64" width="108" height="8" rx="4" fill="#d6402b"/>
      <path d="M40 62c0-26 26-40 60-40s60 14 60 40z" fill="#e8ab4f"/>
      <g fill="#fff4d6"><ellipse cx="78" cy="42" rx="4" ry="2" transform="rotate(-20 78 42)"/><ellipse cx="100" cy="36" rx="4" ry="2"/><ellipse cx="122" cy="42" rx="4" ry="2" transform="rotate(20 122 42)"/><ellipse cx="90" cy="52" rx="4" ry="2"/><ellipse cx="112" cy="52" rx="4" ry="2"/></g>`;
  },
  fries(r) {
    let sticks = '';
    for (let i = 0; i < 14; i += 1) {
      const x = 62 + i * 6.8;
      const top = 26 + Math.floor(r() * 26);
      sticks += `<rect x="${x.toFixed(1)}" y="${top}" width="7" height="70" rx="2" fill="#f2c14e" transform="rotate(${(i - 7) * 2.4} ${x.toFixed(1)} 100)"/>`;
    }
    return `${shadow()}${sticks}<path d="M56 78h88l-9 52a6 6 0 01-6 5H71a6 6 0 01-6-5z" fill="#d6402b"/><path d="M56 78h88l-1.6 9H57.6z" fill="#fff" opacity=".35"/>`;
  },
  rice(r) {
    let t = bowl('#f2dc93');
    t += scatter(r, 46, (x, y, rr) => `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="5" ry="1.8" fill="#fffaf0" transform="rotate(${Math.floor(rr() * 180)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`);
    t += scatter(r, 9, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6" fill="#e0782d"/>`);
    t += scatter(r, 5, (x, y) => `<rect x="${(x - 6).toFixed(1)}" y="${(y - 5).toFixed(1)}" width="12" height="10" rx="4" fill="#8a4a22"/>`);
    t += scatter(r, 8, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.8" fill="#3f9a3f"/>`);
    return t;
  },
  curry(r) {
    let t = bowl('#cf4f1c');
    t += '<path d="M62 70c10-10 20 10 32 0s20-10 30 2" fill="none" stroke="#f7d9a8" stroke-width="5" stroke-linecap="round" opacity=".85"/>';
    t += scatter(r, 6, (x, y) => `<rect x="${(x - 5).toFixed(1)}" y="${(y - 5).toFixed(1)}" width="10" height="10" rx="2.5" fill="#f5deac"/>`);
    t += scatter(r, 10, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2" fill="#3c9b45"/>`);
    t += '<path d="M150 122l22-14 8 22z" fill="#e6b55e"/><path d="M26 124l22-18 6 20z" fill="#e6b55e"/>';
    return t;
  },
  noodles(r) {
    let t = bowl('#f0dca0');
    for (let i = 0; i < 9; i += 1) {
      const y = 38 + i * 8;
      t += `<path d="M${58 + r() * 6} ${y}c10-9 18 9 28 0s18-9 28 0 14 6 ${18 + r() * 4} 0" fill="none" stroke="#d6a948" stroke-width="3.4" stroke-linecap="round"/>`;
    }
    t += scatter(r, 5, (x, y) => `<rect x="${(x - 3).toFixed(1)}" y="${(y - 3).toFixed(1)}" width="6" height="6" rx="1.5" fill="#d6402b" opacity=".85"/>`);
    t += scatter(r, 10, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2" fill="#3f9a3f"/>`);
    t += '<ellipse cx="128" cy="56" rx="13" ry="10" fill="#fff"/><circle cx="128" cy="56" r="5.5" fill="#f5a623"/>';
    return t;
  },
  pasta(r) {
    let t = bowl('#e9d9b0');
    for (let i = 0; i < 8; i += 1) {
      t += `<path d="M${60 + r() * 8} ${40 + i * 8}c12-10 20 10 30 0s18-10 26 0" fill="none" stroke="#f1c46a" stroke-width="4" stroke-linecap="round"/>`;
    }
    t += '<path d="M72 70c8-8 18 8 28 0s16-8 24 0" fill="none" stroke="#c4351d" stroke-width="10" stroke-linecap="round" opacity=".85"/>';
    t += scatter(r, 9, (x, y) => `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="4" ry="2" fill="#2f8f3a"/>`);
    return t;
  },
  salad(r) {
    let t = bowl('#cfe8b0');
    t += scatter(r, 16, (x, y, rr) => `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="10" ry="5.5" fill="${rr() > 0.5 ? '#4ea044' : '#7bbd52'}" transform="rotate(${Math.floor(rr() * 180)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`);
    t += scatter(r, 6, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5" fill="#d9402b"/><circle cx="${(x - 1.5).toFixed(1)}" cy="${(y - 1.5).toFixed(1)}" r="1.4" fill="#fff" opacity=".6"/>`);
    t += scatter(r, 9, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="#d8b068"/>`);
    t += scatter(r, 4, (x, y) => `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="7" ry="4" fill="#b8d96a"/>`);
    return t;
  },
  soup(r) {
    let t = bowl('#e6a23a');
    t += '<circle cx="100" cy="74" r="38" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="3"/><circle cx="100" cy="74" r="24" fill="none" stroke="#fff" stroke-opacity=".2" stroke-width="3"/>';
    t += scatter(r, 9, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="#8a4a22"/>`);
    t += scatter(r, 9, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2" fill="#3f9a3f"/>`);
    return t;
  },
  wrap() {
    return `${shadow(100, 128, 66)}
      <g transform="rotate(-18 100 76)">
        <rect x="36" y="54" width="128" height="46" rx="23" fill="#e8c27a"/>
        <rect x="104" y="54" width="60" height="46" rx="23" fill="#f3d894"/>
        <ellipse cx="160" cy="77" rx="12" ry="21" fill="#f3d894" stroke="#d1a24c" stroke-width="2"/>
        <circle cx="158" cy="68" r="5" fill="#4ea044"/><circle cx="162" cy="80" r="5" fill="#d9402b"/><circle cx="156" cy="86" r="4.2" fill="#e8dcc0"/>
        <rect x="36" y="64" width="52" height="26" rx="12" fill="#c8c8c8" opacity=".9"/>
        <path d="M44 64v26M54 64v26M64 64v26M74 64v26" stroke="#a9a9a9" stroke-width="1.4"/>
      </g>`;
  },
  dosa(r) {
    return `${shadow(100, 134, 74)}
      <path d="M22 98c10-44 68-60 150-46-18 20-72 58-150 46z" fill="#dcA04c" />
      <path d="M22 98c10-44 68-60 150-46-18 20-72 58-150 46z" fill="#e9b45f"/>
      <path d="M40 90c26-26 70-34 120-32" fill="none" stroke="#c78a36" stroke-width="3" opacity=".7"/>
      <path d="M52 96c28-18 62-28 106-24" fill="none" stroke="#c78a36" stroke-width="2" opacity=".5"/>
      <circle cx="44" cy="124" r="14" fill="#fff"/><circle cx="44" cy="124" r="10" fill="#f3f0e6"/><circle cx="44" cy="124" r="6" fill="#d9ead0"/>
      <circle cx="82" cy="126" r="12" fill="#fff"/><circle cx="82" cy="126" r="8.5" fill="#e87b3b"/>
      ${scatter(r, 0, () => '')}`;
  },
  idli() {
    return `${shadow(100, 128, 66)}
      <ellipse cx="100" cy="100" rx="66" ry="22" fill="#fff"/><ellipse cx="100" cy="98" rx="58" ry="17" fill="#f1efe8"/>
      <g fill="#fffdf6" stroke="#e5dfcf" stroke-width="2"><ellipse cx="68" cy="88" rx="22" ry="16"/><ellipse cx="108" cy="82" rx="22" ry="16"/><ellipse cx="138" cy="96" rx="20" ry="14"/></g>
      <g fill="#b6521e" opacity=".75"><circle cx="64" cy="82" r="1.6"/><circle cx="72" cy="90" r="1.6"/><circle cx="104" cy="76" r="1.6"/><circle cx="114" cy="86" r="1.6"/><circle cx="134" cy="92" r="1.6"/></g>
      <circle cx="40" cy="48" r="12" fill="#fff"/><circle cx="40" cy="48" r="8" fill="#6fae4a"/>`;
  },
  dumplings() {
    let d = '';
    [[62, 76], [100, 62], [138, 78], [82, 104], [122, 106]].forEach(([x, y], i) => {
      d += `<g transform="rotate(${(i - 2) * 12} ${x} ${y})"><path d="M${x - 20} ${y}c0-18 40-18 40 0 0 12-8 16-20 16s-20-4-20-16z" fill="#f8efdc" stroke="#e2d2b0" stroke-width="2"/><path d="M${x - 14} ${y - 8}v10M${x - 7} ${y - 11}v12M${x} ${y - 12}v13M${x + 7} ${y - 11}v12M${x + 14} ${y - 8}v10" stroke="#dccaa2" stroke-width="1.6"/></g>`;
    });
    return `${shadow()}<circle cx="100" cy="76" r="58" fill="#d8b070"/><circle cx="100" cy="76" r="52" fill="none" stroke="#b98a4a" stroke-width="3"/>${d}`;
  },
  samosa() {
    return `${shadow()}
      <circle cx="100" cy="74" r="58" fill="#fff"/>
      <path d="M52 108l36-64 36 64z" fill="#d98a35"/><path d="M52 108l36-64 36 64z" fill="none" stroke="#a9611c" stroke-width="2.4"/>
      <path d="M96 100l32-58 32 58z" fill="#e5a047" stroke="#a9611c" stroke-width="2.4"/>
      <circle cx="88" cy="86" r="2" fill="#a9611c"/><circle cx="130" cy="82" r="2" fill="#a9611c"/><circle cx="112" cy="94" r="2" fill="#a9611c"/>`;
  },
  skewers(r) {
    let t = `${shadow(100, 132, 70)}`;
    [58, 92].forEach((y, row) => {
      t += `<rect x="22" y="${y}" width="156" height="3.6" rx="1.8" fill="#c9a56a"/>`;
      for (let i = 0; i < 5; i += 1) {
        const x = 44 + i * 26;
        const col = i % 2 === 0 ? (row ? '#b3401f' : '#c7512a') : (r() > 0.5 ? '#4ea044' : '#e6b02e');
        t += `<rect x="${x}" y="${y - 12}" width="22" height="27" rx="8" fill="${col}"/><rect x="${x + 3}" y="${y - 9}" width="8" height="5" rx="2.5" fill="#fff" opacity=".25"/>`;
      }
    });
    t += '<path d="M150 122a22 22 0 0144 0z" fill="#f4cf3e"/><path d="M158 122a14 14 0 0128 0z" fill="#f9e27a"/>';
    return t;
  },
  cake() {
    return `${shadow(100, 134, 62)}
      <path d="M44 112V70L156 56v56a6 6 0 01-6 6H50a6 6 0 01-6-6z" fill="#6b3a23"/>
      <path d="M44 92l112-14v10L44 102z" fill="#f8e7cc"/>
      <path d="M44 70L156 56l-6-12-98 12z" fill="#3f2113"/>
      <path d="M44 70c8 12 14 0 22 10s16-4 24 8 16-6 26 6 14-10 22 2 12-8 18-4V56L44 70z" fill="#4d2916"/>
      <circle cx="132" cy="44" r="9" fill="#c2182f"/><path d="M132 36c4-8 10-8 14-12" stroke="#2f7a34" stroke-width="2.4" fill="none"/>`;
  },
  icecream() {
    return `${shadow(100, 136, 36)}
      <path d="M72 78h56l-28 56z" fill="#d79a4a"/><path d="M82 80l18 44M100 80l0 54M118 80l-18 44M76 92h48M86 108h28" stroke="#a9701f" stroke-width="2" opacity=".6"/>
      <circle cx="100" cy="60" r="30" fill="#f6d7e0"/><circle cx="100" cy="36" r="26" fill="#fbf0cf"/>
      <path d="M74 66c8 8 14-4 22 6s14-6 20 4 8-4 10-6" fill="none" stroke="#fff" stroke-width="3" opacity=".7"/>
      <circle cx="100" cy="12" r="6" fill="#c2182f"/>`;
  },
  glass() {
    return `${shadow(100, 136, 36)}
      <path d="M118 8l-6 62" stroke="#d6402b" stroke-width="5" stroke-linecap="round"/>
      <path d="M68 32h64l-8 96a8 8 0 01-8 6H84a8 8 0 01-8-6z" fill="#fff" opacity=".55" stroke="#000" stroke-opacity=".12" stroke-width="2"/>
      <path d="M71 48h58l-6 78a6 6 0 01-6 5H83a6 6 0 01-6-5z" fill="#f4a53b"/>
      <path d="M70 40c10-8 18 4 30-2s20 6 30-2v10H70z" fill="#fff4dc"/>
      <path d="M82 62v56" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".35"/>`;
  },
  cup() {
    return `${shadow(100, 134, 60)}
      <path d="M86 38c-6-8 6-12 0-22M104 38c-6-8 6-12 0-22M122 38c-6-8 6-12 0-22" fill="none" stroke="#b8b0a4" stroke-width="3" stroke-linecap="round" opacity=".7"/>
      <ellipse cx="100" cy="122" rx="62" ry="10" fill="#fff"/><ellipse cx="100" cy="120" rx="52" ry="7" fill="#efe9de"/>
      <path d="M58 56h84v34a42 38 0 01-84 0z" fill="#fff" stroke="#000" stroke-opacity=".08" stroke-width="2"/>
      <path d="M142 62c18-2 22 22 2 28" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/>
      <ellipse cx="100" cy="58" rx="42" ry="8" fill="#a65e2c"/><ellipse cx="100" cy="57" rx="30" ry="4" fill="#c88346"/>`;
  },
  sweets(r) {
    let t = bowl('#b3501f', '#fff');
    t += scatter(r, 0, () => '');
    [[78, 62], [108, 58], [92, 86], [124, 84], [70, 90]].forEach(([x, y]) => {
      t += `<circle cx="${x}" cy="${y}" r="15" fill="#7a3314"/><circle cx="${x - 4}" cy="${y - 5}" r="4" fill="#fff" opacity=".25"/>`;
    });
    t += '<circle cx="100" cy="74" r="50" fill="none" stroke="#f1b25a" stroke-width="5" opacity=".6"/>';
    return t;
  },
  waffle(r) {
    let t = `${shadow()}<circle cx="100" cy="74" r="58" fill="#fff"/><circle cx="100" cy="74" r="50" fill="#e3ad58"/>`;
    for (let i = -3; i <= 3; i += 1) {
      t += `<path d="M${100 + i * 14} 28V120M52 ${74 + i * 14}H148" stroke="#b9822f" stroke-width="3" opacity=".55"/>`;
    }
    t += '<path d="M62 56c10 14 22-6 34 8s24-6 36 8" fill="none" stroke="#8a3f12" stroke-width="7" stroke-linecap="round" opacity=".85"/>';
    t += scatter(r, 6, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="#b0245b"/>`);
    t += scatter(r, 3, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="#3e5fa8"/>`);
    return t;
  },
  bread(r) {
    let t = `${shadow()}<ellipse cx="100" cy="76" rx="76" ry="46" fill="#e6bb70"/><ellipse cx="100" cy="76" rx="68" ry="40" fill="#f0cd8a"/>`;
    t += scatter(r, 12, (x, y) => `<ellipse cx="${(x * 1.1 - 10).toFixed(1)}" cy="${y.toFixed(1)}" rx="6" ry="3.4" fill="#9c6226" opacity=".55"/>`);
    t += scatter(r, 10, (x, y) => `<circle cx="${(x * 1.1 - 10).toFixed(1)}" cy="${y.toFixed(1)}" r="1.8" fill="#3c8f3c"/>`);
    return t;
  },
  plate() {
    return `${shadow()}<circle cx="100" cy="74" r="58" fill="#fff"/><circle cx="100" cy="74" r="44" fill="#f3ece0"/>
      <path d="M78 96V54M84 96V54M90 96V54M84 54c0 0 6-8 6 0M120 96V54c10 0 14 12 14 22z" stroke="#9a9086" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
};

const BACKGROUNDS = {
  pizza: '#fff0dc', burger: '#fff1d6', fries: '#ffeccc', rice: '#fdf3d6', curry: '#ffe6d6', noodles: '#fff4d9',
  pasta: '#fde8dc', salad: '#e8f5dc', soup: '#fff0d6', wrap: '#fdf0d8', dosa: '#fff0d8', idli: '#eef6e6',
  dumplings: '#fdf0e0', samosa: '#fdf0dc', skewers: '#ffe9dc', cake: '#f6e8e0', icecream: '#fde9ef', glass: '#fff1e0',
  cup: '#f4ebe0', sweets: '#fdeedb', waffle: '#fdf0dc', bread: '#fbf1dc', plate: '#f4efe6'
};

/** Decide which illustration fits a dish. */
export function dishKind(name = '', category = '') {
  const t = `${name} ${category}`.toLowerCase();
  const has = (re) => re.test(t);
  if (has(/ice cream|gelato/)) return 'icecream';
  if (has(/\bshake\b|smoothie|\blassi\b|lemonade|cold coffee|\biced\b|juice|mocktail/)) return 'glass';
  if (has(/chai|coffee|tea\b|cappuccino/)) return 'cup';
  if (has(/pizza/)) return 'pizza';
  if (has(/burger/)) return 'burger';
  if (has(/fries|rings/)) return 'fries';
  if (has(/waffle|crepe|pancake/)) return 'waffle';
  if (has(/cake|brownie|tiramisu|velvet|cheesecake|pastry|parfait|truffle slice/)) return 'cake';
  if (has(/jamun|kesari|halwa|bites|rasgulla|payasam|sweet/)) return 'sweets';
  if (has(/soup/)) return 'soup';
  if (has(/momo|dumpling|spring roll/)) return 'dumplings';
  if (has(/samosa/)) return 'samosa';
  if (has(/dosa|uttapam/)) return 'dosa';
  if (has(/idli|vada/)) return 'idli';
  if (has(/wrap|roll|shawarma\s*wrap/)) return 'wrap';
  if (has(/ramen|noodle|hakka|chowmein/)) return 'noodles';
  if (has(/pasta|penne|fettuccine|spaghetti|risotto|arrabbiata/)) return 'pasta';
  if (has(/salad|bowl|bento|chickpea|quinoa/)) return has(/paneer|tikka bowl|rice bowl/) ? 'curry' : 'salad';
  if (has(/butter chicken|\bdal\b|chole|palak|manchurian|paneer/)) return 'curry';
  if (has(/biryani|pulao|rice|pongal|bath\b/)) return 'rice';
  if (has(/tikka|kebab|skewer|wings|chicken 65/)) return 'skewers';
  if (has(/naan|roti|focaccia|kulcha|bread/)) return 'bread';
  if (has(/curry|masala|dal\b|chole|paneer|butter chicken|palak|manchurian|chilli|plate|gravy/)) return 'curry';
  return 'plate';
}

/** SVG markup for a dish picture. */
export function dishArt(item) {
  const name = item.name || item.item_name || '';
  const kind = dishKind(name, item.category || '');
  const r = rng(hash(name));
  const tint = (Number(hash(name) % 24) - 12) / 100; // tiny background shift so neighbours differ
  const bg = BACKGROUNDS[kind] || '#f4efe6';
  const body = KINDS[kind](r);
  return `<svg class="dish-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${escAttr(name)}" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="${bg}"/><circle cx="${tint > 0 ? 160 : 40}" cy="30" r="46" fill="#fff" opacity=".35"/>${body}</svg>`;
}

function escAttr(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Picture for a dish: the restaurant's own photo when there is one, otherwise the illustration. */
export function dishPicture(item, className = 'dish-pic') {
  const url = item.image_url && /^https:\/\//i.test(item.image_url) ? item.image_url : '';
  if (url) {
    return `<div class="${className}"><img src="${escAttr(url)}" alt="${escAttr(item.name || '')}" loading="lazy" referrerpolicy="no-referrer" data-fallback="${escAttr(dishArt(item))}" /></div>`;
  }
  return `<div class="${className}">${dishArt(item)}</div>`;
}
