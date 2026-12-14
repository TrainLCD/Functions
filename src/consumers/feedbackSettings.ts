// MobileApp appends these localized lines after a blank line in feedback reports.
const settingsLabels = new Map([
  [
    '試験的機能',
    [
      'タッチ不可モード',
      '列車種別・バス系統の違いを検知',
      'リモートTTSの強制切替',
    ],
  ],
  [
    'Experimental Features',
    [
      'Untouchable Mode',
      'Detect service pattern mismatches',
      'Force Remote TTS',
    ],
  ],
]);

export function splitFeedbackSettings(description: string) {
  const separator = description.lastIndexOf('\n\n');
  if (separator < 0) return { description };
  const [heading, ...lines] = description.slice(separator + 2).split('\n');
  const labels = settingsLabels.get(heading);
  if (!labels || lines.join('\n').length > 1024) return { description };

  const [touch, pattern, tts] = labels;
  const isToggle = (line: string) => /^[^:\n]+: (ON|OFF)$/.test(line);
  if (
    !lines[0]?.startsWith(`${touch}: `) ||
    !lines[1]?.startsWith(`${pattern}: `) ||
    !lines.some((line) => line.startsWith(`${tts}: `)) ||
    !lines.every(
      (line) =>
        isToggle(line) ||
        (line.startsWith(`${tts}: `) && /^.+: (auto|on|off)$/.test(line))
    )
  )
    return { description };

  return {
    description: description.slice(0, separator),
    experimentalSettings: lines.join('\n'),
  };
}
