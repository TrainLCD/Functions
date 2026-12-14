import { splitFeedbackSettings } from './feedbackSettings';

it.each([
  [
    '試験的機能',
    'タッチ不可モード: OFF\n列車種別・バス系統の違いを検知: OFF\n停車判定に磁気を併用: OFF\nセンサーで列車の発車・停車を検出: OFF\nリモートTTSの強制切替: auto',
  ],
  [
    'Experimental Features',
    'Untouchable Mode: ON\nDetect service pattern mismatches: OFF\nForce Remote TTS: auto\nTelemetry: ON',
  ],
])('末尾の %s を分離する', (heading, settings) => {
  expect(splitFeedbackSettings(`報告\n\n${heading}\n${settings}`)).toEqual({
    description: '報告',
    experimentalSettings: settings,
  });
});

it.each(['報告', '報告\n\n試験的機能\nタッチ不可モード: OFF\n反応しません'])(
  '利用者が書いた本文を保持する',
  (description) =>
    expect(splitFeedbackSettings(description)).toEqual({ description })
);
