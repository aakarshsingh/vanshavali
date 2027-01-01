// Bilingual EN / HI UI translations for core toolbar, search, help,
// export dialog, loading/error states, and version history.

export const TRANSLATIONS = Object.freeze({
  en: Object.freeze({
    lang_toggle_title: 'Toggle language',
    help_title: 'Controls & help',
    history_title: 'Version history',
    lock_locked: 'Locked',
    lock_editing: 'Editing',
    lock_locked_title: 'Locked — click to enable editing',
    lock_editing_title: 'Editing — click to lock',
    search_placeholder: 'Search names…',
    search_label: 'Search names',
    search_clear: 'Clear search',
    search_empty: 'No matches',
    search_spouse: 'Spouse:',
    search_child_of: 'Child of',
    zoom_in: 'Zoom in',
    zoom_out: 'Zoom out',
    fit_screen: 'Fit to screen',
    minimap_title: 'Toggle minimap',
    minimap_label: 'Minimap',
    add_short: 'Add',
    add_person: 'Add Person',
    add_root_title: 'Add person',
    export_label: 'Export',
    more_actions: 'More actions',
    loading_tree: 'Loading family tree…',
    error_load: 'Could not load the family tree. Check your connection and try again.',
    retry: 'Retry',
    empty_hint: 'Unlock and click Add to add the first ancestor',
    help_heading: 'Controls & Help',
    help_close: 'Close help',
    help_lock: 'Lock (toolbar) — view-only by default; click or tap to unlock and edit',
    help_pan_zoom: 'Pan & Zoom — drag or scroll to pan; pinch on touchscreens or Ctrl + Scroll on desktop to zoom',
    help_search: 'Search — find anyone by English or Hindi name',
    help_inspect: 'Inspect — tap any card (or hover on desktop) to view details and highlight lineage to the root',
    help_copy: 'Copy a name — click or tap a card, then select the name in the panel that opens',
    help_collapse: '− / + at a card’s base — collapse or expand that branch',
    help_minimap: 'Minimap — toggle and drag the box to move across large trees',
    help_edit_heading: 'When unlocked:',
    help_edit_card: 'Tap a card (bottom sheet) or click / hover ✎ on desktop — edit details or add a child',
    help_edit_menu: 'Right-click a card (desktop) or use Add (toolbar / ⋮ menu) — add, edit, or delete',
    help_edit_spouse: 'Tick Married to add a spouse; untick Living to record a death year',
    export_heading: 'Export',
    export_format: 'Format',
    export_review: 'Review (A4 — tree + lists)',
    export_paper: 'Page size (PDF)',
    export_orient: 'Orientation (PDF)',
    export_landscape: 'Landscape (wide)',
    export_portrait: 'Portrait (rotated 90°)',
    export_lang: 'Language',
    export_lang_en: 'English',
    export_lang_hi: 'Hindi',
    cancel: 'Cancel',
    save: 'Save',
    close: 'Close',
    edit_title_en: 'Edit Tree Title (English)',
    edit_title_hi: 'Edit Tree Title (Hindi)',
    title_required: 'English title is required.',
    title_failed: 'Title update failed.',
    demo_banner_text: 'Demo mode · changes stay in your browser',
    demo_admin_link: 'Open Demo Admin',
    demo_reset_btn: 'Reset Demo',
    demo_reset_toast: 'Demo reset to initial family',
    history_heading: 'Version History',
    history_loading: 'Loading…',
    history_empty: 'No changes recorded yet.',
    history_error: 'Could not load history.',
    history_reverted: 'reverted',
  }),
  hi: Object.freeze({
    lang_toggle_title: 'भाषा बदलें',
    help_title: 'नियंत्रण और सहायता',
    history_title: 'संशोधन इतिहास',
    lock_locked: 'लॉक',
    lock_editing: 'संपादन',
    lock_locked_title: 'लॉक — संपादन शुरू करने के लिए क्लिक करें',
    lock_editing_title: 'संपादन चालू — लॉक करने के लिए क्लिक करें',
    search_placeholder: 'नाम खोजें…',
    search_label: 'नाम खोजें',
    search_clear: 'खोज साफ़ करें',
    search_empty: 'कोई परिणाम नहीं',
    search_spouse: 'जीवनसाथी:',
    search_child_of: 'संतान:',
    zoom_in: 'ज़ूम इन',
    zoom_out: 'ज़ूम आउट',
    fit_screen: 'स्क्रीन में फ़िट करें',
    minimap_title: 'मिनीमैप दिखाएँ / छिपाएँ',
    minimap_label: 'मिनीमैप',
    add_short: 'जोड़ें',
    add_person: 'व्यक्ति जोड़ें',
    add_root_title: 'व्यक्ति जोड़ें',
    export_label: 'निर्यात',
    more_actions: 'अन्य विकल्प',
    loading_tree: 'वंशावली लोड हो रही है…',
    error_load: 'वंशावली लोड नहीं हो सकी। इंटरनेट जांचें और पुनः प्रयास करें।',
    retry: 'पुनः प्रयास करें',
    empty_hint: 'पहले पूर्वज को जोड़ने के लिए अनलॉक करें और जोड़ें पर क्लिक करें',
    help_heading: 'नियंत्रण और सहायता',
    help_close: 'सहायता बंद करें',
    help_lock: 'लॉक (टूलबार) — डिफ़ॉल्ट रूप से केवल देखने के लिए; संपादन हेतु अनलॉक करें',
    help_pan_zoom: 'पैन और ज़ूम — खींचें या स्क्रॉल करें; टचस्क्रीन पर पिंच या डेस्कटॉप पर Ctrl + स्क्रॉल से ज़ूम करें',
    help_search: 'खोज — अंग्रेज़ी या हिंदी नाम से किसी को भी खोजें',
    help_inspect: 'विवरण देखें — किसी भी कार्ड पर टैप (या डेस्कटॉप पर होवर) करके वंशावली और विवरण देखें',
    help_copy: 'नाम कॉपी करें — कार्ड पर क्लिक या टैप करें, फिर खुलने वाले पैनल में नाम चुनें',
    help_collapse: 'कार्ड के नीचे − / + — उस शाखा को समेटें या फैलाएँ',
    help_minimap: 'मिनीमैप — बड़ी वंशावली में घूमने के लिए बॉक्स खींचें',
    help_edit_heading: 'अनलॉक होने पर:',
    help_edit_card: 'कार्ड पर टैप करें (नीचे का पैनल) या डेस्कटॉप पर ✎ क्लिक करें — विवरण बदलें या संतान जोड़ें',
    help_edit_menu: 'कार्ड पर राइट-क्लिक करें (डेस्कटॉप) या जोड़ें (टूलबार / ⋮ मेनू) का उपयोग करें',
    help_edit_spouse: 'जीवनसाथी जोड़ने के लिए विवाहित चुनें; मृत्यु वर्ष हेतु जीवित से टिक हटाएँ',
    export_heading: 'निर्यात',
    export_format: 'प्रारूप',
    export_review: 'समीक्षा (A4 — वृक्ष + सूची)',
    export_paper: 'पृष्ठ आकार (PDF)',
    export_orient: 'अभिविन्यास (PDF)',
    export_landscape: 'लैंडस्केप (चौड़ा)',
    export_portrait: 'पोर्ट्रेट (90° घुमाया)',
    export_lang: 'भाषा',
    export_lang_en: 'अंग्रेज़ी',
    export_lang_hi: 'हिन्दी',
    cancel: 'रद्द करें',
    save: 'सहेजें',
    close: 'बंद करें',
    edit_title_en: 'वृक्ष का शीर्षक संपादित करें (अंग्रेज़ी)',
    edit_title_hi: 'वृक्ष का शीर्षक संपादित करें (हिन्दी)',
    title_required: 'अंग्रेज़ी शीर्षक आवश्यक है।',
    title_failed: 'शीर्षक अपडेट विफल रहा।',
    demo_banner_text: 'डेमो मोड · बदलाव केवल आपके ब्राउज़र में रहते हैं',
    demo_admin_link: 'डेमो एडमिन खोलें',
    demo_reset_btn: 'डेमो रीसेट करें',
    demo_reset_toast: 'डेमो प्रारंभिक परिवार पर रीसेट हो गया',
    history_heading: 'संशोधन इतिहास',
    history_loading: 'लोड हो रहा है…',
    history_empty: 'अभी तक कोई बदलाव दर्ज नहीं है।',
    history_error: 'इतिहास लोड नहीं हो सका।',
    history_reverted: 'पूर्ववत',
  }),
});

export function t(key, lang = 'en') {
  const dict = lang === 'hi' ? TRANSLATIONS.hi : TRANSLATIONS.en;
  if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
  if (Object.prototype.hasOwnProperty.call(TRANSLATIONS.en, key)) return TRANSLATIONS.en[key];
  return key;
}

export function applyI18n(lang = 'en', docOverride) {
  const doc = docOverride || (typeof document !== 'undefined' ? document : null);
  if (!doc) return;
  const normalized = lang === 'hi' ? 'hi' : 'en';
  if (doc.documentElement) doc.documentElement.lang = normalized;

  const langLbl = doc.getElementById?.('lang-label');
  if (langLbl) langLbl.textContent = normalized.toUpperCase();

  doc.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key, normalized);
  });
  doc.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      el.placeholder = t(key, normalized);
      el.setAttribute('placeholder', t(key, normalized));
    }
  });
  doc.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) {
      el.title = t(key, normalized);
      el.setAttribute('title', t(key, normalized));
    }
  });
  doc.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria');
    if (key) el.setAttribute('aria-label', t(key, normalized));
  });
}

export function syncHelpVisibility(locked, docOverride) {
  const doc = docOverride || (typeof document !== 'undefined' ? document : null);
  doc?.querySelectorAll('#help-popover .help-edit-only').forEach((el) => {
    el.hidden = Boolean(locked);
  });
}

export function syncLockButton(locked, lang = 'en', docOverride) {
  const doc = docOverride || (typeof document !== 'undefined' ? document : null);
  const btn = doc?.getElementById?.('btn-lock');
  if (!btn) return;
  const titleText = t(locked ? 'lock_locked_title' : 'lock_editing_title', lang);
  btn.setAttribute('aria-pressed', String(locked));
  btn.setAttribute('aria-label', titleText);
  btn.title = titleText;
  btn.textContent = '';
  const icon = doc.createElement('i');
  icon.setAttribute('data-lucide', locked ? 'lock' : 'lock-open');
  const label = doc.createElement('span');
  label.id = 'lock-label';
  label.textContent = t(locked ? 'lock_locked' : 'lock_editing', lang);
  btn.append(icon, label);
  if (typeof window !== 'undefined') window.lucide?.createIcons?.(btn);
}

export function formatSearchHint(person, personMap, parentOf, lang = 'en') {
  const parts = [];
  const spouse = lang === 'hi' ? (person.spouse_hi || person.spouse_en) : (person.spouse_en || person.spouse_hi);
  if (spouse) parts.push(`${t('search_spouse', lang)} ${spouse}`);
  const parent = parentOf[person.id] ? personMap[parentOf[person.id]] : null;
  if (parent) parts.push(`${t('search_child_of', lang)} ${lang === 'hi' ? (parent.name_hi || parent.name_en) : (parent.name_en || parent.name_hi)}`);
  return parts.join(' · ');
}

if (typeof window !== 'undefined') {
  window.i18n = { t, applyI18n, syncHelpVisibility, syncLockButton, formatSearchHint, TRANSLATIONS };
}
