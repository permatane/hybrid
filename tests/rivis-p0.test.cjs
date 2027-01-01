const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const support = fs.readFileSync(path.join(root, 'hybrid/rivis.support.js'), 'utf8');
const ai = fs.readFileSync(path.join(root, 'hybrid/rivis.ai.js'), 'utf8');

function extractHelpers() {
  const start = support.indexOf('/* RIVIS_P0_HELPERS_START');
  const end = support.indexOf('/* RIVIS_P0_HELPERS_END */');
  assert.ok(start >= 0 && end > start, 'P0 helper block exists');
  const singular = support.match(/function seoSingularWord\(word\)\{[^\n]+\}/);
  assert.ok(singular, 'seoSingularWord exists');
  const context = {
    console,
    setTimeout,
    document: undefined,
    resolveAdobeCategoryCode(idea, meta = {}) {
      if (context.isGraphicResourceMetadata(idea, meta)) return 8;
      return context.RIVIS_P0.rivisSubjectCategoryCode(idea, meta) || 8;
    },
    isGraphicResourceMetadata(idea) {
      const explicit = `${idea.suggestedAssetType || ''} ${idea.productionType || ''} ${idea.composition || ''}`.toLowerCase();
      if (/template|tracker|worksheet|planner|checklist|label set|tag set|icon set|background|texture/.test(explicit)) return true;
      return context.RIVIS_P0.rivisFormatKind(idea) === 'seamless';
    },
    metadataValidator(idea, meta) {
      const failures = context.RIVIS_P0.rivisMetadataSemanticFailures(idea, meta);
      return { failCount: failures.length, failures };
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${singular[0]}\n${support.slice(start, end)}`, context);
  return context.RIVIS_P0;
}

const P0 = extractHelpers();

function pixels(width, height, painter) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = painter(x, y);
      const i = (y * width + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
  return data;
}
const white = [255, 255, 255];
const ink = [30, 90, 60];

test('0W8Y seamless gagal tidak Ready', () => {
  const data = pixels(64, 64, (x, y) => (x < 20 && y > 10 && y < 50 ? ink : white));
  const proof = P0.rivisFormatProofFromPixels(data, 64, 64, {
    suggestedAssetType: 'seamless pattern tile', mainSubject: 'leaf motif',
  });
  assert.equal(proof.status, 'REVIEW');
  assert.match(proof.checks[0].detail, /seamless belum terbukti/);
});

test('C5GK overlap element Review', () => {
  // One merged blob where a 6-item element set was claimed.
  const data = pixels(80, 80, (x, y) => (x > 15 && x < 65 && y > 25 && y < 55 ? ink : white));
  const proof = P0.rivisFormatProofFromPixels(data, 80, 80, {
    productionType: 'collection', suggestedAssetType: 'element set', collectionItemCount: 6,
    mainSubject: 'garden elements',
  });
  assert.equal(proof.status, 'REVIEW');
  assert.match(proof.checks.map(c => c.detail).join(' '), /overlap\/menyatu/);
});

test('FJT0 isolated CHECK tidak Ready', () => {
  const data = pixels(64, 64, (x, y) => (x < 12 || (x > 25 && x < 40 && y > 25 && y < 40) ? ink : white));
  const proof = P0.rivisFormatProofFromPixels(data, 64, 64, {
    suggestedAssetType: 'isolated clipart', mainSubject: 'fox',
  });
  assert.equal(proof.status, 'REVIEW');
  const status = P0.rivisStatusReason({
    generatedImageUrl: 'x', metadata: { stockTitle: 'Fox', keywords: [], imageGrounded: false },
    visualPreflight: { status: 'REVIEW' },
  });
  assert.equal(status.label, 'Needs review');
});

test('1FB6 copy-space hilang Review, 7927 centre kosong lolos overlay', () => {
  const filled = pixels(80, 80, (x, y) => (x > 8 && x < 72 && y > 8 && y < 72 ? ((x + y) % 16 < 8 ? ink : [190, 120, 70]) : white));
  const fail = P0.rivisFormatProofFromPixels(filled, 80, 80, {
    suggestedAssetType: 'greeting card frame', suggestedComposition: 'empty centre copy space',
    mainSubject: 'cottage',
  });
  assert.equal(fail.status, 'REVIEW');
  assert.match(fail.checks.map(c => c.detail).join(' '), /centre kosong belum terbukti/);

  const frame = pixels(80, 80, (x, y) => (x < 10 || x > 69 || y < 10 || y > 69 ? ink : white));
  const pass = P0.rivisFormatProofFromPixels(frame, 80, 80, {
    suggestedAssetType: 'greeting card frame', suggestedComposition: 'empty centre copy space',
    mainSubject: 'wildflower frame',
  });
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.overlay.center, 0);
});

test('T13E line-art tidak lolos purity', () => {
  const data = pixels(64, 64, (x, y) => (x > 8 && x < 56 && y > 8 && y < 56 ? [220, 40, 40] : white));
  const proof = P0.rivisFormatProofFromPixels(data, 64, 64, {
    suggestedAssetType: 'line art', creativeDirection: 'monoline', mainSubject: 'cat',
  });
  assert.equal(proof.status, 'REVIEW');
  assert.match(proof.checks.map(c => c.detail).join(' '), /Bukan line art murni/);
});

test('AVCW/JV3O metadata subjek title/top10, keyword aneh dan kategori gagal, diff tampil', () => {
  const idea = {
    mainSubject: 'folk lighthouse', conceptName: 'Coastal greeting card',
    suggestedAssetType: 'greeting card frame', suggestedComposition: 'empty centre copy space',
    supportingElements: 'wave ocean sea rock shore sky beach coast',
    finalGenerationPrompt: 'folk lighthouse coast wave ocean greeting card sea rock shore sky beach',
  };
  const bad = {
    stockTitle: 'Coastal scene for greeting card',
    keywords: ['coast', 'sea', 'card', 'folk', 'wave', 'ocean', 'sky', 'rock', 'shore', 'beach',
      'solitary', 'perched', 'all', 'enclose'],
    adobeCategoryCode: 8,
  };
  const failures = P0.rivisMetadataSemanticFailures(idea, bad);
  assert.ok(failures.some(f => /main subject must appear in title/.test(f)));
  assert.ok(failures.some(f => /first 10 keywords/.test(f)));
  assert.ok(failures.some(f => /weird\/non-visible/.test(f)));
  assert.ok(failures.some(f => /category 8 does not match/.test(f)));

  const good = {
    stockTitle: 'Folk Lighthouse Coastal Greeting Card',
    keywords: ['lighthouse', 'folk', 'coast', 'wave', 'ocean', 'greeting', 'card', 'sea', 'rock', 'shore'],
    adobeCategoryCode: 11,
  };
  assert.equal(P0.rivisMetadataSemanticFailures(idea, good).length, 0);
  const diff = P0.rivisMetadataDiff(bad, good);
  assert.match(diff, /title:/);
  assert.match(diff, /keyword \+lighthouse/);
  assert.match(diff, /category: 8 → 11/);
});

test('IJ9M Opportunity cap 64 hipotesis, label 1K jujur, dominant colors tidak overflow', () => {
  const capped = P0.rivisCapOpportunity({ mainSubject: 'monstera leaf' }, 100);
  assert.equal(capped.score, 64);
  assert.equal(capped.hypothesis, true);
  const proven = P0.rivisCapOpportunity({
    seoResearch: {
      autocompletePhrases: ['monstera clipart', 'monstera leaf svg', 'tropical leaf clipart'],
      demandSource: 'Adobe Stock autocomplete', demandDate: '2026-12-27',
      shelfFormat: 'isolated clipart page 1',
    },
  }, 92);
  assert.equal(proven.score, 92);
  assert.equal(proven.hypothesis, false);
  assert.match(P0.rivisResolutionLabel('1K'), /di bawah 4 MP/);
  assert.match(P0.rivisResolutionLabel('4K'), /dapat tetap ~4 MP/);
  assert.match(ai, /Math\.min\(224,Math\.floor\(v\/32\)\*32\)/);
  assert.doesNotMatch(ai, /Math\.round\(r\/32\)\*32/);
});

test('status Prompt palsu, Outdated diff, Ready gerbang, Needs review beralasan', () => {
  assert.equal(P0.rivisPromptDiff('a  lighthouse\n', 'a lighthouse').changed, false);
  const diff = P0.rivisPromptDiff('folk lighthouse by sea', 'folk lighthouse by ocean with waves');
  assert.equal(diff.changed, true);
  assert.match(diff.summary, /ocean/);
  assert.equal(P0.rivisStatusReason({}).label, 'Draft');
  assert.equal(P0.rivisStatusReason({ generatedImageUrl: 'x', imagePromptOutdated: true }).label, 'Outdated');
  const review = P0.rivisStatusReason({
    generatedImageUrl: 'x',
    metadata: { stockTitle: 'Lighthouse', keywords: ['lighthouse'], imageGrounded: true, adobeCategoryCode: 11 },
    mainSubject: 'lighthouse',
    visualPreflight: { status: 'REVIEW' },
  });
  assert.equal(review.label, 'Needs review');
  assert.match(review.reason, /Visual Preflight/);
});

test('anti-similar Aman/Waspada/Parkir dengan pembanding dan alasan', () => {
  const idea = {
    ideaId: 'a', mainSubject: 'folk lighthouse', targetBuyer: 'UK greeting card maker',
    designNeed: 'birthday card', suggestedAssetType: 'greeting card frame',
  };
  const same = { ...idea, ideaId: 'b', shortCode: 'AVCW' };
  const parked = P0.rivisAntiSimilarGate(idea, [same]);
  assert.equal(parked.status, 'Parkir');
  assert.equal(parked.against, 'AVCW');
  assert.match(parked.reason, /recolor saja bukan pembeda/);
  const safe = P0.rivisAntiSimilarGate(idea, [{ ideaId: 'c', mainSubject: 'monstera leaf' }]);
  assert.equal(safe.status, 'Aman');
});

test('Custom HEX valid persis input, invalid ditolak jelas', () => {
  const valid = P0.rivisValidateCustomHex('#AABBCC, #112233 #FF0000');
  assert.equal(valid.ok, true);
  assert.equal(valid.colors.join(' '), '#AABBCC #112233 #FF0000');
  const bad = P0.rivisValidateCustomHex('#AABBCC, merah, #12345');
  assert.equal(bad.ok, false);
  assert.equal(bad.invalid.join(' '), 'merah #12345');
  assert.match(support, /siap masuk prompt\/ringkasan persis input/);
});

test('Solid/No BG default tercentang, manual OFF tetap dihormati, preset Kat benar', () => {
  assert.match(support, /<input type=\\"checkbox\\" id=\\"solidBackgroundCheckbox\\" checked class=/);
  assert.match(support, /if\(id==='solidBackgroundCheckbox'\)continue;/);
  assert.match(ai, /solidBackground:outputMode==='vector'&&checked\('solidBackgroundCheckbox',true\)/);
  assert.doesNotMatch(ai, /checked\('solidBackgroundCheckbox',false\)/);
  assert.match(ai, /solidBackgroundChecked:chosenOutputMode==='vector'&&byId\('solidBackgroundCheckbox'\)\?\.checked!==false/);
  assert.match(ai, /idea\.solidBackgroundChecked\?\?\(byId\('solidBackgroundCheckbox'\)\?\.checked\?\?state\.solidBackgroundChecked\?\?true\)/);
  assert.match(support, /setCheck\('solidBackgroundCheckbox',true\)/);
});

test('preset Kat hanya opsi produksi dan peringatan 1K/gradasi/detail', () => {
  assert.match(support, /Preset Kat · Vector 2K No Text Solid\/Clean/);
  assert.match(support, /Riset buyer\/job\/kategori\/palet\/style\/composition\/asset tidak diubah/);
  const doc = {
    getElementById(id) {
      return {
        imageResolutionSelect: { value: '1K' },
        gradientColorCheckbox: { checked: true },
        noTextCheckbox: { checked: false },
        solidBackgroundCheckbox: { checked: false },
        svgFriendlyCheckbox: { checked: false },
      }[id];
    },
  };
  const warnings = P0.rivisKatPresetWarnings(doc);
  assert.equal(warnings.length, 5);
  assert.match(warnings.join(' '), /1K ~1 MP/);
  assert.match(warnings.join(' '), /Gradasi ON/);
  assert.match(warnings.join(' '), /Solid\/No BG OFF/);
});

test('Auto metadata sesudah image final dan dedupe validator', () => {
  assert.match(support, /type==='meta'&&\(batchState\.images\|\|discoverAutoPending\.images\)/);
  assert.match(support, /Image All dulu; Meta All sesudah image final/);
  assert.match(support, /metadataValidator\(owner,meta\)\.failCount>0/);
  assert.match(ai, /seriesNeedsMetadata\(i\)&&!seriesNeedsImages\(i\)/);
  assert.match(ai, /rivisMetadataDiff\(previousMetadata,metadata\)/);
});


function extractProductionApi() {
  const start = support.indexOf('function getCardUniqueCode');
  const end = support.indexOf('function checkForDuplicateConcept');
  assert.ok(start >= 0 && end > start, 'production metadata segment exists');
  const context = {
    console,
    setTimeout,
    document: undefined,
    state: { selectedCategory: null, selectedSubcategory: '', savedIdeas: [] },
    scanIpRisk: () => [],
    isRasterIdea: () => false,
    rasterSnapshot: () => ({ format: 'jpg' }),
    isOfflineDemo: () => false,
    seriesSceneAssetIdea: (idea, scene) => ({ ...idea, ...scene }),
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(
    `${support.slice(start, end)}
     globalThis.API = {
       resolveAdobeCategoryCode, isGraphicResourceMetadata, normalizeAdobeKeywords,
       normalizeSeoTitle, metadataValidator, normalizeAdobeStockMetadata,
       rivisProductTypeLabel, rivisDisplayHeading, rivisFormatKind, rivisFormatProofFromPixels,
       rivisFormatProofLines, rivisMetadataSemanticFailures, rivisHasTileProofPass,
       rivisHasIsolatedProofPass, rivisHasCentreProofPass, rivisFormatProofGate,
       rivisCsvExportGate, rivisCsvReady, normalizeAdobeStockMetadata
     };`,
    context
  );
  return context.API;
}

const API = extractProductionApi();

test('9J77-equivalent memakai tile proof dua arah, bukan copy-space/centre', () => {
  const motif = (x, y) => {
    const dx = Math.min(x % 32, 32 - (x % 32));
    const dy = Math.min(y % 32, 32 - (y % 32));
    return dx * dx + dy * dy < 90 ? ink : [238, 226, 198];
  };
  const good = pixels(64, 64, motif);
  const idea = {
    mainSubject: 'botanical leaf motif',
    suggestedAssetType: 'Repeating Tile',
    suggestedComposition: 'empty centre copy space',
  };
  const pass = API.rivisFormatProofFromPixels(good, 64, 64, idea);
  assert.equal(API.rivisFormatKind(idea), 'seamless');
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.checks.map(c => c.name).join('|'), 'Seamless tile 2×2');
  assert.match(API.rivisFormatProofLines(pass)[0], /^Format proof: PASS — Seamless tile 2×2:/);
  assert.equal(API.rivisProductTypeLabel(idea), 'Pattern Tile');

  // Same colours, but the right half is shifted: motif is cut at the seam.
  const shifted = pixels(64, 64, (x, y) => motif(x, x >= 32 ? y + 16 : y));
  const fail = API.rivisFormatProofFromPixels(shifted, 64, 64, idea);
  assert.equal(fail.status, 'REVIEW');
  assert.equal(fail.checks.map(c => c.name).join('|'), 'Seamless tile 2×2');
  assert.match(fail.checks[0].detail, /FAIL di tepi kiri-kanan/);
  assert.match(fail.checks[0].detail, /motif terpotong\/bergeser/);
  assert.match(API.rivisFormatProofLines(fail)[0], /^Format proof: REVIEW — Seamless tile 2×2:/);
  assert.doesNotMatch(fail.checks.map(c => c.name).join(' '), /Copy-space|centre/);
});

test('Z2FK centre dan IIXO isolated tetap PASS, label dan Category benar', () => {
  const wreath = pixels(80, 80, (x, y) => (x < 10 || x > 69 || y < 10 || y > 69 ? ink : white));
  const z2fk = {
    mainSubject: 'botanical wildflower wreath',
    suggestedAssetType: 'Wreath Frame',
    suggestedComposition: 'empty centre copy space',
  };
  const centre = API.rivisFormatProofFromPixels(wreath, 80, 80, z2fk);
  assert.equal(centre.status, 'PASS');
  assert.match(API.rivisFormatProofLines(centre)[0], /^Format proof: PASS — Copy-space\/centre:/);
  assert.equal(API.rivisProductTypeLabel(z2fk), 'Wreath Frame');
  assert.equal(API.resolveAdobeCategoryCode(z2fk, { adobeCategoryCode: 8 }), 14);

  const panda = pixels(80, 80, (x, y) => (x > 24 && x < 56 && y > 20 && y < 62 ? [166, 82, 48] : white));
  const iixo = {
    mainSubject: 'red panda',
    suggestedAssetType: 'Isolated Object',
    suggestedComposition: 'isolated object',
  };
  const isolated = API.rivisFormatProofFromPixels(panda, 80, 80, iixo);
  assert.equal(isolated.status, 'PASS');
  assert.match(API.rivisFormatProofLines(isolated)[0], /^Format proof: PASS — Isolated\/background:/);
  assert.equal(API.rivisProductTypeLabel(iixo), 'Isolated Object');
  assert.equal(API.resolveAdobeCategoryCode(iixo, { adobeCategoryCode: 8 }), 1);
});

test('Category graphic hanya bila produk grafis tepat; ambigu Needs review', () => {
  assert.equal(API.resolveAdobeCategoryCode({
    mainSubject: 'dog appointment card', suggestedAssetType: 'Printable Template',
  }, {}), 8);
  assert.equal(API.resolveAdobeCategoryCode({
    mainSubject: 'botanical leaf motif', suggestedAssetType: 'Repeating Tile',
  }, {}), 14);
  assert.equal(API.resolveAdobeCategoryCode({
    mainSubject: 'abstract motif', suggestedAssetType: 'Repeating Tile',
  }, {}), 8);
  const ambiguous = { mainSubject: 'abstract shape', suggestedAssetType: 'Single Asset' };
  const failures = API.rivisMetadataSemanticFailures(ambiguous, {
    stockTitle: 'Abstract Shape', keywords: ['abstract', 'shape'], adobeCategoryCode: 8,
  });
  assert.ok(failures.some(f => /category is ambiguous.*Needs review/.test(f)));
});

test('validator keyword dua arah: sah lolos, sampah dan klaim prematur gagal spesifik', () => {
  const idea = {
    mainSubject: 'red panda',
    suggestedAssetType: 'Isolated Object',
    suggestedComposition: 'isolated object',
    creativeDirection: 'folk flat illustration',
    finalGenerationPrompt: 'red panda bamboo forest leaf branch tail ear paw nose eye fur wildlife animal nature woodland tree plant green brown cream cute folk flat illustration isolated object sitting climbing eating resting',
    visualPreflight: { status: 'PASS', manualChecks: ['Format proof: PASS — Isolated/background: Background konsisten dan margin subjek aman.'] },
  };
  const goodKeywords = [
    'panda', 'red', 'bamboo', 'forest', 'leaf', 'branch', 'tail', 'ear', 'paw', 'nose',
    'eye', 'fur', 'wildlife', 'animal', 'nature', 'woodland', 'tree', 'plant', 'green',
    'brown', 'cream', 'cute', 'folk', 'flat', 'illustration', 'isolated', 'object',
    'red panda', 'folk art', 'flat design',
  ];
  assert.equal(goodKeywords.length, 30);
  assert.equal(API.rivisMetadataSemanticFailures(idea, {
    stockTitle: 'Red Panda Bamboo Forest Folk Illustration',
    keywords: goodKeywords,
    adobeCategoryCode: 1,
  }).length, 0);

  const badKeywords = [
    ...goodKeywords.slice(0, 24),
    'leaves', 'versatile', 'marketing', 'classroom', 'pand', 'vector', 'seamless',
  ];
  const failures = API.rivisMetadataSemanticFailures(idea, {
    stockTitle: 'Red Panda Vector Seamless Pattern',
    keywords: badKeywords,
    adobeCategoryCode: 8,
  });
  const text = failures.join('\n');
  assert.match(text, /duplicate keyword after normalization: leaves/);
  assert.match(text, /"versatile" is filler/);
  assert.match(text, /"marketing" is filler/);
  assert.match(text, /"classroom" is filler/);
  assert.match(text, /"pand" is truncated/);
  assert.match(text, /split subject phrase.*"red panda"/);
  assert.match(text, /vector claim before converted vector file/);
  assert.match(text, /seamless\/repeat\/tile claim before tile proof/);
  assert.match(text, /category 8 does not match.*expected 1/);
});

test('generator metadata membuang junk, title <70, keyword tepat 30, CSV gate semantik', () => {
  const idea = {
    mainSubject: 'red panda',
    conceptName: 'Red panda bamboo forest',
    suggestedAssetType: 'Isolated Object',
    suggestedComposition: 'isolated object',
    creativeDirection: 'folk flat illustration',
    finalGenerationPrompt: 'red panda bamboo forest leaf branch tail ear paw nose eye fur wildlife animal nature woodland tree plant green brown cream cute folk flat illustration isolated object sitting climbing eating resting',
    visualPreflight: { status: 'PASS', manualChecks: ['Format proof: PASS — Isolated/background: Background konsisten dan margin subjek aman.'] },
  };
  const source = [
    'panda', 'red', 'bamboo', 'forest', 'leaf', 'branch', 'tail', 'ear', 'paw', 'nose',
    'eye', 'fur', 'wildlife', 'animal', 'nature', 'woodland', 'tree', 'plant', 'green',
    'brown', 'cream', 'cute', 'folk', 'flat', 'illustration', 'isolated', 'object',
    'sitting', 'climbing', 'eating', 'resting',
    'versatile', 'marketing', 'classroom', 'vector', 'seamless', 'pand', 'leaves',
  ];
  const title = API.normalizeSeoTitle(idea, {
    stockTitle: 'Red Panda Vector Seamless Pattern Bamboo Forest',
  });
  assert.ok(title.length < 70);
  assert.doesNotMatch(title, /vector|seamless/i);
  const keywords = API.normalizeAdobeKeywords(source, idea, { stockTitle: title });
  assert.equal(keywords.length, 30);
  assert.ok(keywords.slice(0, 10).includes('panda'));
  assert.ok(keywords.slice(10).includes('red panda'));
  assert.ok(keywords.includes('folk art'));
  assert.ok(keywords.includes('flat design'));
  for (const junk of ['versatile', 'marketing', 'classroom', 'vector', 'seamless', 'pand']) {
    assert.ok(!keywords.includes(junk), junk);
  }
  const meta = { stockTitle: title, keywords, adobeCategoryCode: 1 };
  assert.equal(API.metadataValidator(idea, meta).failCount, 0);
  assert.match(support, /csvReady=rivisCsvReady\(idea,meta,meta\?metadataValidator\(idea,meta\)\.failCount:1\)/);
  assert.match(support, /escapeHtml\(rivisProductTypeLabel\(idea\)\)/);
  assert.match(ai, /severity:'pass',area:'Format Proof: '\+check\.name/);
  assert.match(ai, /Format proof: REVIEW — baris bukti format eksplisit belum tersedia/);
});

test('RMCP tile FAIL: klaim seamless gugur, Pattern Tile, Category subjek, CSV CHECK', () => {
  const idea = {
    mainSubject: 'botanical leaf motif',
    conceptName: 'Botanical leaf seamless pattern',
    suggestedAssetType: 'Seamless Pattern Tile',
    suggestedComposition: 'repeating pattern tile',
    creativeDirection: 'folk flat illustration',
    supportingElements: 'leaf fern berry stem',
    finalGenerationPrompt: 'botanical leaf fern berry stem folk flat seamless repeat tile pattern',
    visualPreflight: {
      status: 'REVIEW', score: 89,
      manualChecks: ['Format proof: REVIEW — Seamless tile 2×2: Tile proof 2×2/tepi berlawanan FAIL di tepi kiri-kanan dan atas-bawah; klaim seamless belum terbukti, jangan Ready.'],
      stockReadiness: { status: 'REVIEW', summary: 'Format proof REVIEW.' },
    },
  };
  const meta = {
    stockTitle: 'Botanical Leaf Seamless Repeat Tile Pattern',
    keywords: ['leaf', 'botanical', 'fern', 'berry', 'stem', 'folk', 'flat', 'seamless', 'repeat', 'tile', 'pattern'],
    adobeCategoryCode: 8,
  };
  assert.equal(API.rivisFormatKind(idea), 'seamless');
  assert.equal(API.rivisHasTileProofPass(idea), false);
  assert.equal(API.rivisProductTypeLabel(idea), 'Pattern Tile');
  assert.equal(API.resolveAdobeCategoryCode(idea, meta), 14);
  const failures = API.rivisMetadataSemanticFailures(idea, meta).join('\n');
  assert.match(failures, /seamless\/repeat\/tile claim before tile proof/);
  assert.match(failures, /category 8 does not match.*expected 14/);
  const normalized = API.normalizeAdobeStockMetadata(idea, meta);
  assert.doesNotMatch(normalized.stockTitle, /seamless|repeat|tile/i);
  assert.ok(!normalized.keywords.some(k => /seamless|repeat|tile/.test(k)));
  assert.equal(normalized.adobeCategoryCode, 14);
  assert.equal(API.rivisFormatProofGate(idea).pass, false);
  assert.equal(API.rivisCsvReady(idea, normalized, 0), false);

  const proven = {
    ...idea,
    visualPreflight: {
      status: 'PASS',
      manualChecks: ['Format proof: PASS — Seamless tile 2×2: Tile proof 2×2/tepi berlawanan PASS, seam kontinu.'],
      stockReadiness: { status: 'READY' },
    },
  };
  assert.equal(API.rivisHasTileProofPass(proven), true);
  assert.equal(API.rivisProductTypeLabel(proven), 'Seamless Pattern');
});

test('S5CR wreath centre PASS: Wreath Frame, Category 14, junk dibuang tanpa padding', () => {
  const idea = {
    mainSubject: 'botanical wildflower wreath',
    conceptName: 'Wildflower wreath greeting card',
    categoryName: 'Business',
    suggestedAssetType: 'Single Asset',
    suggestedComposition: 'wreath frame empty centre copy space',
    creativeDirection: 'folk flat illustration',
    supportingElements: 'wildflower leaf stem berry',
    designNeed: 'greeting card template for marketing',
    finalGenerationPrompt: 'botanical wildflower wreath leaf stem berry folk flat greeting card template marketing versatile',
    visualPreflight: {
      status: 'PASS', score: 98,
      manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'],
      stockReadiness: { status: 'READY' },
    },
  };
  assert.equal(API.rivisFormatKind(idea), 'centre');
  assert.equal(API.rivisHasCentreProofPass(idea), true);
  assert.equal(API.rivisProductTypeLabel(idea), 'Wreath Frame');
  assert.equal(API.resolveAdobeCategoryCode(idea, { adobeCategoryCode: 8 }), 14);
  const junk = ['versatile', 'marketing', 'classroom', 'template', 'centered', 'hero', 'wreat', 'leaves'];
  const failures = API.rivisMetadataSemanticFailures(idea, {
    stockTitle: 'Botanical Wildflower Wreath',
    keywords: ['wreath', 'wildflower', 'botanical', 'leaf', 'stem', 'berry', 'folk', 'flat', ...junk],
    adobeCategoryCode: 8,
  }).join('\n');
  assert.match(failures, /filler\/use-case keyword rejected/);
  assert.match(failures, /category 8 does not match.*expected 14/);
  const normalized = API.normalizeAdobeStockMetadata(idea, {
    stockTitle: 'Botanical Wildflower Wreath Copy Space',
    keywords: ['wreath', 'wildflower', 'botanical', 'leaf', 'stem', 'berry', 'folk', 'flat', ...junk],
    adobeCategoryCode: 8,
  });
  for (const term of junk) assert.ok(!normalized.keywords.includes(term), term);
  assert.equal(normalized.adobeCategoryCode, 14);
  assert.ok(normalized.keywords.length < 30, 'keyword sah kurang harus CHECK, bukan padding filler');
  assert.ok(API.metadataValidator(idea, normalized).failCount > 0);
  assert.equal(API.rivisCsvReady(idea, normalized, API.metadataValidator(idea, normalized).failCount), false);
});

test('FOLR isolated: proof isolated bukan copy-space, klaim gugur, Category subjek', () => {
  const idea = {
    mainSubject: 'folk fox',
    conceptName: 'Isolated folk fox',
    categoryName: 'Business',
    suggestedAssetType: 'Single Asset',
    suggestedComposition: 'centered hero copy space',
    creativeDirection: 'folk flat illustration',
    supportingElements: 'tail ear paw fur',
    finalGenerationPrompt: 'folk fox tail ear paw fur orange cream flat isolated object',
  };
  assert.equal(API.rivisFormatKind(idea), 'isolated');
  assert.equal(API.rivisProductTypeLabel(idea), 'Isolated Object');
  assert.equal(API.resolveAdobeCategoryCode(idea, { adobeCategoryCode: 3 }), 1);
  const touching = pixels(64, 64, (x, y) => (x < 28 && y > 18 && y < 48 ? [190, 100, 50] : white));
  const proof = API.rivisFormatProofFromPixels(touching, 64, 64, idea);
  assert.equal(proof.status, 'REVIEW');
  assert.equal(proof.checks.map(c => c.name).join('|'), 'Isolated/background');
  assert.doesNotMatch(proof.checks.map(c => c.name).join(' '), /Copy-space|centre/);
  const reviewed = {
    ...idea,
    visualPreflight: {
      status: 'REVIEW', score: 96,
      manualChecks: API.rivisFormatProofLines(proof),
      stockReadiness: { status: 'REVIEW', summary: 'Format proof REVIEW.' },
    },
  };
  const meta = {
    stockTitle: 'Isolated Folk Fox',
    keywords: ['fox', 'folk', 'tail', 'ear', 'paw', 'fur', 'orange', 'cream', 'flat', 'isolated'],
    adobeCategoryCode: 3,
  };
  assert.equal(API.rivisHasIsolatedProofPass(reviewed), false);
  const failures = API.rivisMetadataSemanticFailures(reviewed, meta).join('\n');
  assert.match(failures, /isolated claim before isolated\/background proof/);
  assert.match(failures, /category 3 does not match.*expected 1/);
  const normalized = API.normalizeAdobeStockMetadata(reviewed, meta);
  assert.doesNotMatch(normalized.stockTitle, /isolated/i);
  assert.ok(!normalized.keywords.includes('isolated'));
  assert.equal(normalized.adobeCategoryCode, 1);
  assert.equal(API.rivisCsvReady(reviewed, normalized, 0), false);
});


test('QU7C isolated plate/shadow false-positive, Category ambigu, keyword opsi, CSV terkunci', () => {
  const idea = {
    mainSubject: 'abstract organic shape',
    conceptName: 'Abstract organic isolated shape',
    subcategory: 'Plants and Flowers',
    suggestedAssetType: 'Isolated Object',
    suggestedComposition: 'isolated object',
    creativeDirection: 'folk flat illustration',
    supportingElements: 'leaf sprig',
    finalGenerationPrompt: 'abstract organic shape leaf botanical gradient text isolated object',
    noTextChecked: true,
    gradientEnabled: false,
  };
  // Cream rectangular plate + darker subject + grey shadow on white. The old
  // corner/margin-only proof passed this; plate/shadow evidence must REVIEW.
  const data = pixels(80, 80, (x, y) => {
    if (x >= 14 && x < 66 && y >= 14 && y < 66) {
      if (x >= 30 && x < 50 && y >= 28 && y < 54) return [190, 100, 50];
      return [238, 226, 198];
    }
    if (x >= 20 && x < 70 && y >= 64 && y < 70) return [232, 232, 232];
    return white;
  });
  const proof = API.rivisFormatProofFromPixels(data, 80, 80, idea);
  assert.equal(proof.status, 'REVIEW');
  assert.equal(proof.checks[0].name, 'Isolated/background');
  assert.match(proof.checks[0].detail, /plate persegi|halo\/shadow|background tidak satu bidang/);
  assert.doesNotMatch(proof.checks[0].name, /Copy-space|centre/);

  const reviewed = {
    ...idea,
    visualPreflight: {
      status: 'REVIEW', score: 99,
      manualChecks: API.rivisFormatProofLines(proof),
      stockReadiness: { status: 'REVIEW', summary: 'Format proof REVIEW.' },
    },
  };
  const meta = {
    stockTitle: 'Abstract Organic Shape Gradient Text Isolated',
    keywords: ['abstract', 'organic', 'shape', 'leaf', 'folk', 'flat', 'gradient', 'text', 'isolated'],
    adobeCategoryCode: 14,
  };
  const failures = API.rivisMetadataSemanticFailures(reviewed, meta).join('\n');
  assert.match(failures, /category is ambiguous.*Needs review/);
  assert.match(failures, /"gradient" contradicts Gradasi OFF/);
  assert.match(failures, /"text" contradicts No Text ON/);
  assert.match(failures, /isolated claim before isolated\/background proof/);
  const normalized = API.normalizeAdobeStockMetadata(reviewed, meta);
  assert.equal(normalized.adobeCategoryCode, 0, 'Category ambigu tidak dipaksa 14');
  assert.doesNotMatch(normalized.stockTitle, /gradient|text|isolated/i);
  assert.ok(!normalized.keywords.includes('gradient'));
  assert.ok(!normalized.keywords.includes('text'));
  assert.ok(!normalized.keywords.includes('isolated'));
  const gate = API.rivisCsvExportGate(reviewed, normalized, API.metadataValidator(reviewed, normalized).failCount);
  assert.equal(gate.ready, false);
  assert.equal(gate.status, 'CHECK');
  assert.match(gate.reasons.join(' '), /Format proof|Validator|Category/);
  assert.equal(API.rivisCsvReady(reviewed, normalized, 0), false);
});

test('OCD4 tile FAIL tombol/aksi CSV CHECK, LCEY centre PASS gate terbuka', () => {
  const ocd4 = {
    mainSubject: 'botanical leaf motif',
    suggestedAssetType: 'Seamless Pattern Tile',
    suggestedComposition: 'repeating pattern tile',
    visualPreflight: {
      status: 'REVIEW',
      manualChecks: ['Format proof: REVIEW — Seamless tile 2×2: Tile proof FAIL di tepi kiri-kanan.'],
      stockReadiness: { status: 'REVIEW' },
    },
  };
  const meta = {
    stockTitle: 'Botanical Leaf Pattern',
    keywords: Array.from({ length: 30 }, (_, i) => 'keyword' + i),
    adobeCategoryCode: 14,
  };
  assert.equal(API.rivisCsvExportGate(ocd4, meta, 0).ready, false);
  assert.match(API.rivisCsvExportGate(ocd4, meta, 0).reasons.join(' '), /Format proof/);
  assert.match(support, /disabled aria-disabled="true"/);
  assert.match(support, /CSV CHECK: export nonaktif sampai format proof PASS, validator 0 FAIL, dan readiness lulus/);
  assert.match(support, /const gate=rivisCsvExportGate\(idea,meta,metadataValidator\(idea,meta\)\.failCount\);\s+if\(!gate\.ready\)\{showToast\('CSV CHECK:/);

  const lcey = {
    mainSubject: 'botanical wildflower wreath',
    suggestedAssetType: 'Wreath Frame',
    suggestedComposition: 'empty centre copy space',
    visualPreflight: {
      status: 'PASS', score: 97,
      manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'],
      stockReadiness: { status: 'READY' },
    },
  };
  assert.equal(API.rivisFormatProofGate(lcey).pass, true);
  assert.equal(API.rivisCsvExportGate(lcey, meta, 0).ready, true);
  assert.equal(API.rivisCsvExportGate(lcey, meta, 1).ready, false, 'validator gagal tetap mengunci CSV');
});


test('isolated bersih dengan kantong background sama tetap PASS; opsi ON tidak kontradiksi', () => {
  const ring = pixels(80, 80, (x, y) => {
    const dx = x - 40, dy = y - 40, d = dx * dx + dy * dy;
    return d > 225 && d < 625 ? ink : white;
  });
  const idea = {
    mainSubject: 'folk leaf wreath',
    suggestedAssetType: 'Isolated Object',
    suggestedComposition: 'isolated object',
    finalGenerationPrompt: 'folk leaf wreath gradient text isolated object',
    noTextChecked: false,
    gradientEnabled: true,
  };
  const proof = API.rivisFormatProofFromPixels(ring, 80, 80, idea);
  assert.equal(proof.status, 'PASS');
  assert.match(proof.checks[0].detail, /tanpa plate\/kantong\/shadow ambigu/);
  const failures = API.rivisMetadataSemanticFailures({
    ...idea,
    visualPreflight: { status: 'PASS', manualChecks: API.rivisFormatProofLines(proof), stockReadiness: { status: 'READY' } },
  }, {
    stockTitle: 'Folk Leaf Wreath Gradient Text',
    keywords: ['wreath', 'leaf', 'folk', 'gradient', 'text', 'isolated'],
    adobeCategoryCode: 14,
  }).join('\n');
  assert.doesNotMatch(failures, /contradicts Gradasi OFF|contradicts No Text ON/);
});

test('N8YK/LOTI/GSVK Category floral konsisten 14, exact graphic 8, ambigu 0', () => {
  const cards = [
    {
      code: 'N8YK', mainSubject: 'botanical floral leaf motif',
      suggestedAssetType: 'Seamless Pattern Tile',
      suggestedComposition: 'repeating pattern tile on solid background',
      visualPreflight: { status: 'PASS', score: 92, manualChecks: ['Format proof: PASS — Seamless tile 2×2: seam kontinu.'], stockReadiness: { status: 'READY' } },
    },
    {
      code: 'LOTI', mainSubject: 'folk floral wildflower wreath',
      suggestedAssetType: 'Wreath Frame',
      suggestedComposition: 'empty centre copy space on solid background texture',
      visualPreflight: { status: 'PASS', score: 98, manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'], stockReadiness: { status: 'READY' } },
    },
    {
      code: 'GSVK', mainSubject: 'botanical floral bouquet',
      suggestedAssetType: 'Isolated Object',
      suggestedComposition: 'isolated object on solid background',
      visualPreflight: { status: 'PASS', score: 97, manualChecks: ['Format proof: PASS — Isolated/background: Background konsisten dan margin subjek aman.'], stockReadiness: { status: 'READY' } },
    },
  ];
  for (const idea of cards) {
    assert.equal(API.resolveAdobeCategoryCode(idea, { adobeCategoryCode: 8 }), 14, idea.code);
    assert.equal(API.isGraphicResourceMetadata(idea, {}), false, idea.code);
  }
  assert.equal(API.resolveAdobeCategoryCode({
    mainSubject: 'floral bouquet', suggestedAssetType: 'Background Texture',
    suggestedComposition: 'full frame background texture',
  }, {}), 8, 'exact background/texture product tetap Graphic Resources');
  assert.equal(API.resolveAdobeCategoryCode({
    mainSubject: 'floral bouquet', suggestedAssetType: 'Printable Template',
  }, {}), 8, 'exact template tetap Graphic Resources');
  const ambiguous = {
    mainSubject: 'abstract shape', suggestedAssetType: 'Isolated Object',
    suggestedComposition: 'isolated object on solid background',
  };
  assert.equal(API.resolveAdobeCategoryCode(ambiguous, { adobeCategoryCode: 14 }), 0);
  assert.ok(API.rivisMetadataSemanticFailures(ambiguous, {
    stockTitle: 'Abstract Shape', keywords: ['abstract', 'shape'], adobeCategoryCode: 14,
  }).some(f => /category is ambiguous.*Needs review/.test(f)));
});

test('keyword lemah exact/varian/frasa ditolak, sah bertahan, kurang 30 CSV terkunci', () => {
  const idea = {
    mainSubject: 'folk floral wildflower wreath',
    conceptName: 'Floral wildflower wreath frame',
    suggestedAssetType: 'Wreath Frame',
    suggestedComposition: 'empty centre copy space on solid background',
    creativeDirection: 'folk flat illustration',
    supportingElements: 'botanical wildflower leaf stem petal bloom berry',
    finalGenerationPrompt: 'folk floral botanical wildflower wreath leaf stem petal bloom berry sage cream flat illustration using featuring avoiding any raster texture none strictly fill',
    visualPreflight: { status: 'PASS', score: 98, manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'], stockReadiness: { status: 'READY' } },
  };
  const weak = ['using', 'featuring', 'avoiding', 'any', 'raster', 'texture', 'none', 'strictly', 'fill',
    'use', 'used', 'feature', 'avoid', 'fills', 'textures', 'using floral', 'featuring leaf'];
  const good = ['wreath', 'wildflower', 'floral', 'botanical', 'leaf', 'stem', 'petal', 'bloom',
    'berry', 'folk', 'flat', 'sage', 'cream'];
  const failures = API.rivisMetadataSemanticFailures(idea, {
    stockTitle: 'Floral Wildflower Wreath',
    keywords: [...good, ...weak],
    adobeCategoryCode: 8,
  }).join('\n');
  for (const term of ['using', 'featuring', 'avoiding', 'any', 'raster', 'texture', 'none', 'strictly', 'fill']) {
    assert.match(failures, new RegExp(`"${term}" is filler`), term);
  }
  assert.match(failures, /category 8 does not match.*expected 14/);
  const normalized = API.normalizeAdobeStockMetadata(idea, {
    stockTitle: 'Floral Wildflower Wreath Using Texture',
    keywords: [...good, ...weak],
    adobeCategoryCode: 8,
  });
  assert.equal(normalized.adobeCategoryCode, 14);
  assert.doesNotMatch(normalized.stockTitle, /using|raster|strictly/i);
  for (const term of weak) assert.ok(!normalized.keywords.includes(term), term);
  for (const term of good) assert.ok(normalized.keywords.includes(term), term);
  assert.ok(normalized.keywords.length < 30, 'keyword sah kurang tidak dipadding filler');
  assert.ok(API.metadataValidator(idea, normalized).failCount > 0);
  assert.equal(API.rivisCsvExportGate(idea, normalized, API.metadataValidator(idea, normalized).failCount).ready, false);
  assert.equal(API.rivisCsvReady(idea, normalized, 0), false, 'proof PASS saja tidak membuka CSV bila keyword <30');

  const textureProduct = {
    mainSubject: 'abstract texture', suggestedAssetType: 'Background Texture',
    suggestedComposition: 'full frame background texture',
    finalGenerationPrompt: 'abstract texture background',
  };
  const textureFailures = API.rivisMetadataSemanticFailures(textureProduct, {
    stockTitle: 'Abstract Background Texture',
    keywords: ['abstract', 'background', 'texture'],
    adobeCategoryCode: 8,
  }).join('\n');
  assert.doesNotMatch(textureFailures, /"texture" is filler|"background" is filler/);
});

test('NI96/5PPY/OKEM keyword lemah baru ditolak, Category/proof/CSV gate tetap', () => {
  const weak = ['influence', 'small', 'field', 'shape', 'intentional', 'rhythm',
    'clean', 'sharp', 'solid', 'friendly', 'edge', 'blocking'];
  const cards = [
    {
      code: 'NI96', mainSubject: 'botanical floral leaf motif',
      conceptName: 'Floral leaf seamless pattern',
      suggestedAssetType: 'Seamless Pattern Tile',
      suggestedComposition: 'repeating pattern tile on solid background',
      creativeDirection: 'folk flat illustration',
      supportingElements: 'botanical floral leaf stem petal bloom berry',
      finalGenerationPrompt: 'folk floral leaf pattern solid background clean paths svg friendly sharp edge intentional rhythm influence blocking small field shape',
      visualPreflight: { status: 'PASS', score: 92, manualChecks: ['Format proof: PASS — Seamless tile 2×2: seam kontinu.'], stockReadiness: { status: 'READY' } },
    },
    {
      code: '5PPY', mainSubject: 'folk floral wildflower wreath',
      conceptName: 'Floral wildflower wreath frame',
      suggestedAssetType: 'Wreath Frame',
      suggestedComposition: 'empty centre copy space on solid background',
      creativeDirection: 'folk flat illustration',
      supportingElements: 'botanical wildflower leaf stem petal bloom berry',
      finalGenerationPrompt: 'folk floral wreath solid background clean paths svg friendly sharp edge intentional rhythm influence blocking small field shape',
      visualPreflight: { status: 'PASS', score: 95, manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'], stockReadiness: { status: 'READY' } },
    },
    {
      code: 'OKEM', mainSubject: 'botanical floral bouquet',
      conceptName: 'Floral bouquet isolated object',
      suggestedAssetType: 'Isolated Object',
      suggestedComposition: 'isolated object on solid background',
      creativeDirection: 'folk flat illustration',
      supportingElements: 'botanical floral leaf stem petal bloom berry',
      finalGenerationPrompt: 'folk floral bouquet solid background clean paths svg friendly sharp edge intentional rhythm influence blocking small field shape',
      visualPreflight: { status: 'REVIEW', score: 90, manualChecks: ['Format proof: REVIEW — Isolated/background: kantong tertutup bukan background terhubung ke tepi.'], stockReadiness: { status: 'REVIEW' } },
    },
  ];
  const good = ['floral', 'botanical', 'leaf', 'stem', 'petal', 'bloom', 'berry', 'folk', 'flat'];
  for (const idea of cards) {
    assert.equal(API.resolveAdobeCategoryCode(idea, { adobeCategoryCode: 8 }), 14, idea.code);
    const failures = API.rivisMetadataSemanticFailures(idea, {
      stockTitle: 'Floral Botanical Leaf', keywords: [...good, ...weak], adobeCategoryCode: 14,
    }).join('\n');
    for (const term of weak) assert.match(failures, new RegExp(`"${term}" is filler`), `${idea.code} ${term}`);
    const normalized = API.normalizeAdobeStockMetadata(idea, {
      stockTitle: 'Floral Botanical Leaf Influence Intentional',
      keywords: [...good, ...weak], adobeCategoryCode: 14,
    });
    for (const term of weak) assert.ok(!normalized.keywords.includes(term), `${idea.code} normalized ${term}`);
    assert.doesNotMatch(normalized.stockTitle, /influence|intentional/i, idea.code);
    assert.ok(normalized.keywords.length < 30, `${idea.code} tidak dipadding`);
    assert.equal(API.rivisCsvExportGate(idea, normalized, API.metadataValidator(idea, normalized).failCount).ready, false, idea.code);
    assert.equal(API.rivisCsvReady(idea, normalized, 0), false, `${idea.code} CSV terkunci keyword <30`);
  }
});

test('keyword lemah varian/frasa ditolak; sah spesifik bertahan', () => {
  const idea = {
    mainSubject: 'folk floral wildflower wreath', conceptName: 'Floral wreath frame',
    suggestedAssetType: 'Wreath Frame', suggestedComposition: 'empty centre on solid background',
    creativeDirection: 'folk flat illustration',
    supportingElements: 'botanical wildflower leaf stem petal',
    finalGenerationPrompt: 'folk floral wreath solid background clean paths svg friendly',
    visualPreflight: { status: 'PASS', score: 95, manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'], stockReadiness: { status: 'READY' } },
  };
  const variants = ['influenced', 'influencing', 'intentionally', 'smaller', 'smallest',
    'fields', 'shapes', 'rhythmic', 'cleaned', 'cleaning', 'sharply', 'sharpness',
    'solidly', 'friendlier', 'friendliest', 'edges', 'edged',
    'influence floral', 'intentional design', 'blocking leaf', 'small floral',
    'solid background', 'clean path', 'friendly fox', 'sharp edge'];
  const failures = API.rivisMetadataSemanticFailures(idea, {
    stockTitle: 'Floral Wildflower Wreath', keywords: ['wreath', 'floral', ...variants], adobeCategoryCode: 14,
  }).join('\n');
  for (const term of variants) assert.match(failures, new RegExp(`"${term}" is filler`), term);
  const normalized = API.normalizeAdobeStockMetadata(idea, {
    stockTitle: 'Floral Wildflower Wreath', keywords: ['wreath', 'floral', 'wildflower', ...variants], adobeCategoryCode: 14,
  });
  for (const term of variants) assert.ok(!normalized.keywords.includes(term), `normalized ${term}`);

  // Sah spesifik: terbukti subjek/detail/style/format, bukan prompt leakage.
  const proven = [
    [{ mainSubject: 'wildflower field', conceptName: 'Wildflower field scene', supportingElements: 'wildflower grass' }, 'field'],
    [{ mainSubject: 'geometric shape set', conceptName: 'Geometric shape collection', suggestedAssetType: 'Element Set' }, 'shape'],
    [{ mainSubject: 'small cottage', conceptName: 'Small cottage garden' }, 'small'],
    [{ mainSubject: 'drum music rhythm', conceptName: 'Music rhythm drum', supportingElements: 'drum beat' }, 'rhythm'],
    [{ mainSubject: 'botanical leaf', conceptName: 'Botanical leaf', creativeDirection: 'clean minimal line illustration' }, 'clean'],
    [{ mainSubject: 'hawthorn branch', conceptName: 'Hawthorn branch', detailFocus: 'sharp thorn detail' }, 'sharp'],
    [{ mainSubject: 'abstract solid color', conceptName: 'Solid color background', suggestedAssetType: 'Background Texture' }, 'solid'],
    [{ mainSubject: 'friendly fox', conceptName: 'Friendly fox character' }, 'friendly'],
    [{ mainSubject: 'paper frame', conceptName: 'Paper frame', detailFocus: 'deckle edge paper border' }, 'edge'],
    [{ mainSubject: 'floral bouquet', conceptName: 'Floral bouquet', creativeDirection: 'color blocking folk illustration' }, 'color blocking'],
  ];
  for (const [partial, term] of proven) {
    const provenIdea = { creativeDirection: 'folk flat illustration', supportingElements: '', ...partial };
    const f = API.rivisMetadataSemanticFailures(provenIdea, {
      stockTitle: partial.conceptName, keywords: [term], adobeCategoryCode: 14,
    }).join('\n');
    assert.doesNotMatch(f, new RegExp(`"${term}" is filler`), `sah ${term}: ${f}`);
  }
});

test('1EKC/JUP4/P491 heading proof, Opportunity, typo, label isolated', () => {
  const ekc = {
    mainSubject: 'botanical floral leaf motif', conceptName: 'Floral Leaf Seamless Pattern',
    suggestedAssetType: 'Seamless Pattern Tile', suggestedComposition: 'repeating pattern tile',
    visualPreflight: { status: 'REVIEW', manualChecks: ['Format proof: REVIEW — Seamless tile 2×2: seam terputus.'], stockReadiness: { status: 'REVIEW' } },
  };
  assert.equal(API.rivisProductTypeLabel(ekc), 'Pattern Tile');
  assert.doesNotMatch(API.rivisDisplayHeading(ekc), /seamless/i);
  assert.match(API.rivisDisplayHeading(ekc), /Pattern Tile/);
  assert.equal(P0.rivisCapOpportunity(ekc, 64).score, 64);
  assert.match(support, /stored\?\?64/);
  assert.doesNotMatch(support, /totalScore:null,\nbreakdown:\{\}/);

  const jup = {
    mainSubject: 'eucalyptus wildflower wreath', conceptName: 'Eucalyptus Wildflower Wreath Frame',
    suggestedAssetType: 'Wreath Frame', suggestedComposition: 'empty centre copy space',
    supportingElements: 'eucalyptus leaf wildflower stem',
    visualPreflight: { status: 'PASS', manualChecks: ['Format proof: PASS — Copy-space/centre: kosong terbukti.'], stockReadiness: { status: 'READY' } },
  };
  const typoFailures = API.rivisMetadataSemanticFailures(jup, {
    stockTitle: 'Eucalytus Wildflower Wreath', keywords: ['wreath', 'eucalytus'], adobeCategoryCode: 14,
  }).join('\n');
  assert.match(typoFailures, /eucalytus.*typo.*eucalyptus/i);
  const normalized = API.normalizeAdobeStockMetadata(jup, {
    stockTitle: 'Eucalytus Wildflower Wreath', keywords: ['wreath', 'eucalytus', 'wildflower'], adobeCategoryCode: 14,
  });
  assert.ok(normalized.keywords.includes('eucalyptus'));
  assert.ok(!normalized.keywords.includes('eucalytus'));
  assert.doesNotMatch(normalized.stockTitle, /eucalytus/i);

  const p491 = {
    mainSubject: 'botanical floral bouquet', conceptName: 'Floral Bouquet Centre Frame',
    suggestedAssetType: 'Isolated Object', suggestedComposition: 'centred hero frame composition on solid background',
    supportingElements: 'botanical floral leaf stem petal',
    finalGenerationPrompt: 'floral bouquet solid background clean paths svg friendly sharp edge',
    visualPreflight: { status: 'PASS', manualChecks: ['Format proof: PASS — Isolated/background: background solid terbukti.'], stockReadiness: { status: 'READY' } },
  };
  assert.equal(API.rivisFormatKind(p491), 'isolated');
  assert.equal(API.rivisProductTypeLabel(p491), 'Isolated Object');
  assert.doesNotMatch(API.rivisDisplayHeading(p491), /centre frame/i);
  const weak = ['centre', 'frame', 'solid', 'clean', 'friendly', 'sharp', 'edge', 'influence', 'intentional'];
  const failures = API.rivisMetadataSemanticFailures(p491, {
    stockTitle: 'Floral Botanical Bouquet', keywords: ['floral', 'bouquet', ...weak], adobeCategoryCode: 14,
  }).join('\n');
  for (const term of weak) assert.match(failures, new RegExp(`"${term}" is filler`), term);
  const norm491 = API.normalizeAdobeStockMetadata(p491, {
    stockTitle: 'Floral Botanical Bouquet', keywords: ['floral', 'bouquet', 'botanical', ...weak], adobeCategoryCode: 14,
  });
  for (const term of weak) assert.ok(!norm491.keywords.includes(term), `normalized ${term}`);
});


test('P8CG/8016/4VO2 isolated eksplisit menang atas pattern, tile ambigu REVIEW', () => {
  const p8cg={mainSubject:'botanical floral leaf motif',conceptName:'Floral Leaf Seamless Pattern',suggestedAssetType:'Seamless Pattern Tile',suggestedComposition:'repeating pattern tile',visualPreflight:{status:'PASS',manualChecks:['Format proof: PASS — Seamless tile 2×2: seam kontinu.'],stockReadiness:{status:'READY'}}};
  assert.equal(API.rivisFormatKind(p8cg),'seamless');
  assert.equal(API.rivisProductTypeLabel(p8cg),'Seamless Pattern');
  const wreath={mainSubject:'eucalyptus wildflower wreath',conceptName:'Eucalyptus Wreath Frame',suggestedAssetType:'Wreath Frame',suggestedComposition:'empty centre copy space',visualPreflight:{status:'PASS',manualChecks:['Format proof: PASS — Copy-space/centre: kosong terbukti.'],stockReadiness:{status:'READY'}}};
  assert.equal(API.rivisFormatKind(wreath),'centre');
  assert.equal(API.rivisProductTypeLabel(wreath),'Wreath Frame');
  const v42={mainSubject:'botanical floral bouquet',conceptName:'Floral Bouquet Seamless Pattern',suggestedAssetType:'Isolated Object',suggestedComposition:'repeating pattern tile seamless motif on solid background',supportingElements:'botanical floral leaf stem petal',visualPreflight:{status:'PASS',manualChecks:['Format proof: PASS — Seamless tile 2×2: seam kontinu.'],stockReadiness:{status:'READY'}}};
  assert.equal(API.rivisFormatKind(v42),'isolated');
  assert.equal(API.rivisProductTypeLabel(v42),'Isolated Object');
  assert.doesNotMatch(API.rivisDisplayHeading(v42),/seamless|pattern|tile/i);
  const proof=API.rivisFormatProofFromPixels(pixels(80,80,(x,y)=>(x>24&&x<56&&y>20&&y<62?[166,82,48]:white)),80,80,v42);
  assert.match(API.rivisFormatProofLines(proof)[0],/^Format proof: PASS — Isolated\/background:/);
  const weak=['seamless','pattern','tile','repeat','centre','frame','solid','clean','friendly','sharp','edge'];
  const failures=API.rivisMetadataSemanticFailures(v42,{stockTitle:'Floral Bouquet Seamless Pattern',keywords:['floral','bouquet',...weak],adobeCategoryCode:14}).join('\n');
  assert.match(failures,/seamless\/repeat\/tile claim/);
  for(const term of weak)assert.match(failures,new RegExp(`"${term}" is filler`),term);
  const norm=API.normalizeAdobeStockMetadata(v42,{stockTitle:'Floral Bouquet Seamless Pattern',keywords:['floral','bouquet','botanical',...weak],adobeCategoryCode:14});
  for(const term of weak)assert.ok(!norm.keywords.includes(term),`normalized ${term}`);
  // Ambiguous tile edges (moderate opposite-edge difference) must REVIEW.
  const amb=API.rivisFormatProofFromPixels(pixels(64,64,(x,y)=>[200+x,210,190]),64,64,p8cg);
  assert.equal(amb.status,'REVIEW');
  assert.match(amb.checks[0].detail,/REVIEW ambigu|FAIL/);
});

test('CSV gabungan blokir total: kartu FAIL disebut, gagal simpan tanpa CSV parsial, semua lulus N baris', () => {
  const meta = {
    stockTitle: 'Botanical Wildflower Wreath Frame',
    keywords: Array.from({ length: 30 }, (_, i) => 'keyword' + i),
    adobeCategoryCode: 14,
  };
  const readyCard = code => ({
    ideaId: 'idea-' + code, shortCode: code,
    mainSubject: 'botanical wildflower wreath',
    suggestedAssetType: 'Wreath Frame',
    suggestedComposition: 'empty centre copy space',
    visualPreflight: {
      status: 'PASS',
      manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'],
      stockReadiness: { status: 'READY' },
    },
    metadata: meta,
  });
  const assess = (idea, m) => ({ meta: m, failCount: idea.shortCode === 'bad1' ? 2 : 0 });

  // (a) One validator-FAIL card blocks everything and is named by code.
  const blocked = P0.rivisCombinedCsvPlan([readyCard('ok01'), readyCard('bad1')], assess);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.stage, 'gate');
  assert.equal(blocked.rowCount, 0);
  assert.equal(blocked.blockers.map(b => b.code).join(','), 'BAD1');
  assert.match(blocked.blockers[0].reasons.join(' '), /Validator metadata belum 0 FAIL/);

  // Missing metadata also blocks, named, instead of being silently skipped.
  const noMeta = readyCard('nom1'); delete noMeta.metadata;
  const blockedNoMeta = P0.rivisCombinedCsvPlan([readyCard('ok01'), noMeta], assess);
  assert.equal(blockedNoMeta.allowed, false);
  assert.equal(blockedNoMeta.blockers.map(b => b.code).join(','), 'NOM1');

  // (b) One failed save: no partial CSV/manifest plan, failed card named.
  const partial = P0.rivisCombinedCsvPlan(
    [readyCard('ok01'), readyCard('ok02')], assess,
    { saved: 1, total: 2, failures: [{ name: 'OK02', error: 'Drive 500' }] },
  );
  assert.equal(partial.allowed, false);
  assert.equal(partial.stage, 'save');
  assert.equal(partial.rowCount, 0);
  assert.equal(partial.blockers.map(b => b.code).join(','), 'OK02');

  // (c) All cards pass and save: combined CSV covers all N rows.
  const cards = [readyCard('ok01'), readyCard('ok02'), readyCard('ok03')];
  const ok = P0.rivisCombinedCsvPlan(cards, assess, { saved: 3, total: 3, failures: [] });
  assert.equal(ok.allowed, true);
  assert.equal(ok.rowCount, 3);

  // Wiring: preflight runs before phase 1, post-save gate before CSV build,
  // and the individual Save toast names the combined-CSV path.
  assert.match(support, /const preflight=rivisCombinedCsvPlan\(libraryIdeas,assess\);[\s\S]{0,900}Fase 1\/2: menyimpan semua kartu/);
  assert.match(support, /const postSave=rivisCombinedCsvPlan\(libraryIdeas,assess,cards\);[\s\S]{0,900}metadata\.csv gabungan dan manifest TIDAK dibuat/);
  assert.match(support, /Metadata individual tersimpan ke Cloud:[\s\S]{0,160}CSV gabungan hanya dibuat dari Cloud All Files/);
});

test('Cloud Selected gerbang ketat: target, FAIL terpilih, gagal simpan, kartu lama tidak ikut', () => {
  const meta = {
    stockTitle: 'Botanical Wildflower Wreath Frame',
    keywords: Array.from({ length: 30 }, (_, i) => 'keyword' + i),
    adobeCategoryCode: 14,
  };
  const readyCard = code => ({
    ideaId: 'idea-' + code, shortCode: code,
    mainSubject: 'botanical wildflower wreath',
    suggestedAssetType: 'Wreath Frame',
    suggestedComposition: 'empty centre copy space',
    visualPreflight: {
      status: 'PASS',
      manualChecks: ['Format proof: PASS — Copy-space/centre: Area kosong terbukti.'],
      stockReadiness: { status: 'READY' },
    },
    metadata: meta,
  });
  const assess = (idea, m) => ({ meta: m, failCount: idea.shortCode === 'bad1' ? 2 : 0 });
  const library = [readyCard('ok01'), readyCard('ok02'), readyCard('bad1'), readyCard('old1')];

  // Jumlah terpilih tidak sama target pool: terblokir sebelum simpan.
  const mismatch = P0.rivisCloudSelectedPlan(library, ['idea-ok01'], 12, assess);
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.stage, 'count');
  assert.equal(mismatch.rowCount, 0);
  assert.match(mismatch.blockers[0].reasons.join(' '), /tidak sama target pool 12/);
  const noTarget = P0.rivisCloudSelectedPlan(library, ['idea-ok01'], '', assess);
  assert.equal(noTarget.allowed, false);
  assert.equal(noTarget.stage, 'count');

  // Kartu terpilih validator FAIL: terblokir dan disebut kodenya.
  const blocked = P0.rivisCloudSelectedPlan(library, ['idea-ok01', 'idea-bad1'], 2, assess);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.stage, 'gate');
  assert.equal(blocked.blockers.map(b => b.code).join(','), 'BAD1');

  // Gagal simpan satu kartu terpilih: tidak ada CSV parsial.
  const partial = P0.rivisCloudSelectedPlan(
    library, ['idea-ok01', 'idea-ok02'], 2, assess,
    { saved: 1, total: 2, failures: [{ name: 'OK02', error: 'Drive 500' }] },
  );
  assert.equal(partial.allowed, false);
  assert.equal(partial.stage, 'save');
  assert.equal(partial.rowCount, 0);
  assert.equal(partial.blockers.map(b => b.code).join(','), 'OK02');

  // Terpilih lulus: CSV N baris hanya dari terpilih, kartu lama tidak ikut
  // dan kartu FAIL yang tidak terpilih tidak menghalangi.
  const ok = P0.rivisCloudSelectedPlan(
    library, ['idea-ok01', 'idea-ok02'], 2, assess,
    { saved: 2, total: 2, failures: [] },
  );
  assert.equal(ok.allowed, true);
  assert.equal(ok.rowCount, 2);
  assert.deepEqual([...ok.selectedCodes], ['OK01', 'OK02']);
  assert.ok(!ok.selectedCodes.includes('OLD1'));
  assert.ok(!ok.selectedCodes.includes('BAD1'));

  // Wiring UI: checkbox kode+judul, target pool, tombol Cloud Selected,
  // simpan hanya id terpilih, CSV dari selectedIdeas.
  assert.match(support, /data-cloud-selected=/);
  assert.match(support, /Cloud Selected · \$\{code\.toUpperCase\(\)\}/);
  assert.match(support, /id="rivisCloudSelectedTarget"/);
  assert.match(support, /data-rsd-action="save-selected"/);
  assert.match(support, /'save-selected':saveSelectedFilesToCloud/);
  assert.match(support, /const preflight=rivisCloudSelectedPlan\(libraryIdeas,\[\.\.\.cloudSelectedIds\],targetCount,assess\)/);
  assert.match(support, /saveAllToCloud\(null,selectedIdeas\.map\(i=>String\(i\.ideaId\)\)\)/);
  assert.match(support, /const withMetadata=selectedIdeas;/);
});
