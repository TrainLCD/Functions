import type { TtsLanguage } from '../utils/ttsVoice';
import { sha256Hex } from './crypto';
import { MODEL } from './elevenlabs/tts';

const HASH_VERSION = 23;

// 旧検査で使っていた「次は」の表記ゆれとキーを維持し、保存済み音声を再利用する。
const startsWithNextStop = (text: string) =>
  /^(?:次|[つツ][ぎギ])[はハ]/u.test(
    text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '')
  );

// JSON.stringify の第2引数に配列を渡すと「その名前のキーだけ」を全階層で
// 直列化する。ネストしたオプションは名前がリストに無いと丸ごと落ちるため、
// キャッシュキーへ含めたい値はすべてトップレベルへ平坦化して渡すこと。
export const computeId = async (payload: {
  enDictionaryId?: string;
  enDictionaryVersionId?: string;
  enVoiceName: string;
  jaVoiceName: string;
  model: string;
  pitch: number | null;
  responseFormat: string;
  speed: number | null;
  textEn: string;
  textJa: string;
}): Promise<string> => {
  // 応答 ID と言語別キャッシュの互換性のため、従来の世代を維持する。
  const version = payload.textJa ? HASH_VERSION + 2 : HASH_VERSION;
  const obj = {
    ...payload,
    version,
    ...(payload.model === MODEL &&
      startsWithNextStop(payload.textJa) && {
        nextIntroCheck: 2,
      }),
  } as const;
  const hashPayload = JSON.stringify(obj, Object.keys(obj).sort());
  return sha256Hex(hashPayload);
};

export const computeAudioId = (
  cacheInputs: Parameters<typeof computeId>[0],
  language: TtsLanguage
) => {
  const ja = language === 'ja';
  return computeId({
    ...cacheInputs,
    textJa: ja ? cacheInputs.textJa : '',
    textEn: ja ? '' : cacheInputs.textEn,
    jaVoiceName: ja ? cacheInputs.jaVoiceName : '',
    enVoiceName: ja ? '' : cacheInputs.enVoiceName,
    enDictionaryId: ja ? undefined : cacheInputs.enDictionaryId,
    enDictionaryVersionId: ja ? undefined : cacheInputs.enDictionaryVersionId,
  });
};
