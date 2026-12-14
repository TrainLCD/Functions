import { hasAddedNextIntro, hasSpokenTag } from './checkedAnnouncement';

it.each([
  ['次はマエバシです。', '通勤電車の次は前橋です。', true],
  ['次はマエバシです。', '「ツウキン デンシャの」次は前橋です。', true],
  ['次はマエバシです。', '次は、前場所です。', false],
  ['ツウキン快速です。', '通勤快速です。', false],
  ['次はマエバシです。', '次は通勤電車です。', false],
])(
  'checks only unexpected tag words at the start of %s / %s',
  (script, transcript, expected) => {
    expect(hasSpokenTag(String(script), String(transcript))).toBe(expected);
  }
);

it.each([
  ['次はテンノウダイです。', '次は次は天皇大です', true],
  ['次はテラハラです。', '次は、つぎは寺原です', true],
  [
    '次はニッポリです。山手線はお乗り換えです。',
    '次は日暮です。次は日暮です。山手線はお乗り換えです',
    true,
  ],
  [
    '次はニッポリです。次はニッポリです。',
    '次は日暮です。次は日暮です。',
    false,
  ],
  ['次は東京です。次は上野です。', '次は東京です。次は上野です。', false],
  ['次は東京、東京です。', '次は東京、東京です', false],
  [
    '次は東京です。東京の次は上野です。',
    '次は東京です。東京の次は上野です',
    false,
  ],
  ['次は次はぎです。', '次は次はぎです', false],
  ['まもなく東京です。', 'まもなく東京です', false],
])('compares the opening of %s to %s', (script, transcript, expected) => {
  expect(hasAddedNextIntro(String(script), String(transcript))).toBe(expected);
});
