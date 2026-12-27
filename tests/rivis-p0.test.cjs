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
    resolveAdobeCategoryCode(idea) {
      const text = `${idea.mainSubject || ''} ${idea.conceptName || ''}`.toLowerCase();
      if (/lighthouse|landscape|coast/.test(text)) return 11;
      if (/monstera|plant|leaf/.test(text)) return 14;
      return 8;
    },
    isGraphicResourceMetadata(idea) {
      return /clipart|frame|pattern|template|sticker/.test(
        `${idea.suggestedAssetType || ''} ${idea.productionType || ''}`.toLowerCase()
      );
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
  const idea = { mainSubject: 'folk lighthouse', conceptName: 'Coastal greeting card' };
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
});

test('Auto metadata sesudah image final dan dedupe validator', () => {
  assert.match(support, /type==='meta'&&\(batchState\.images\|\|discoverAutoPending\.images\)/);
  assert.match(support, /Image All dulu; Meta All sesudah image final/);
  assert.match(support, /metadataValidator\(owner,meta\)\.failCount>0/);
  assert.match(ai, /seriesNeedsMetadata\(i\)&&!seriesNeedsImages\(i\)/);
  assert.match(ai, /rivisMetadataDiff\(previousMetadata,metadata\)/);
});
