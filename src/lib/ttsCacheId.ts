import type { TtsLanguage } from '../utils/ttsVoice';
import { sha256Hex } from './crypto';
import { CONDUCTOR_VOICE_TAGS, MODEL } from './elevenlabs/tts';

const HASH_VERSION = 23;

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
  // Google の既存 ID を維持する。
  const version = payload.textJa ? HASH_VERSION + 2 : HASH_VERSION;
  const obj = {
    ...payload,
    version,
    // 要求した言語の前文だけを含め、本文に車掌タグを付けていた音声と区別する。
    ...(payload.model === MODEL && {
      previousTextJa: payload.textJa ? CONDUCTOR_VOICE_TAGS.ja : undefined,
      previousTextEn: payload.textEn ? CONDUCTOR_VOICE_TAGS.en : undefined,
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
