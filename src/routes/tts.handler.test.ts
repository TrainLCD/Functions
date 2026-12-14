import { verifySessionToken } from '../lib/auth/session';
import { synthesizeSpeech } from '../lib/elevenlabs/tts';
import { synthesizeSpeech as synthesizeGoogleSpeech } from '../lib/google/tts';
import { writeTtsCache } from '../lib/ttsCache';
import type { Env } from '../types';
import { computeId, handleTts } from './tts';

jest.mock('../lib/auth/session', () => ({ verifySessionToken: jest.fn() }));
jest.mock('../lib/ttsCache', () => ({ writeTtsCache: jest.fn() }));
jest.mock('../lib/elevenlabs/tts', () => ({
  ...jest.requireActual('../lib/elevenlabs/tts'),
  synthesizeSpeech: jest.fn(),
}));

jest.mock('../lib/google/tts', () => ({ synthesizeSpeech: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(verifySessionToken).mockResolvedValue({ sub: 'test' } as never);
  jest.mocked(synthesizeSpeech).mockResolvedValue({
    audioContent: 'AQID',
    mimeType: 'audio/mpeg',
  });
  jest.mocked(writeTtsCache).mockResolvedValue();
});

it.each(['miss', 'hit', 'r2-failure'])(
  'uses Imogen despite old overrides on a cache %s',
  async (cacheState) => {
    const inputs = {
      enVoiceName: 'jv41DhCf464zw0TI7I1w',
      jaVoiceName: 'japanese-voice',
      model: 'eleven_v4_turbo',
      pitch: null,
      speed: null,
      responseFormat: 'mp3',
      textEn: 'Keisei, Seibu, Mine, Takamine, Minezaki.',
      textJa: '',
    };
    const expectedId = await computeId(inputs);
    const expectedAudioId = await computeId({ ...inputs, jaVoiceName: '' });
    const get = jest.fn(async (key: string) =>
      key === 'config:tts'
        ? { provider: 'elevenlabs', enVoiceId: 'old-male-voice' }
        : cacheState === 'miss' || key !== `voice:${expectedId}`
          ? null
          : { pathEn: 'en.mp3' }
    );
    const bucketGet = jest.fn(async () => {
      if (cacheState === 'r2-failure') throw new Error('R2 unavailable');
      return { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    });
    const env = {
      ELEVENLABS_API_KEY: 'test',
      TTS_JA_VOICE_ID: 'japanese-voice',
      TTS_EN_VOICE_ID: 'old-environment-voice',
      TTS_SPEED: '0.7',
      TTS_KV: { get },
      TTS_BUCKET: { get: bucketGet },
    } as unknown as Env;
    const waitUntil = jest.fn();
    for (const speed of [0.85, 1.15]) {
      const response = await handleTts(
        new Request('https://example.com/tts', {
          method: 'POST',
          body: JSON.stringify({
            data: {
              textEn: 'Keisei, Seibu, Mine, Takamine, Minezaki.',
              enVoiceName: 'male',
              speed,
            },
          }),
        }),
        env,
        { waitUntil } as unknown as ExecutionContext
      );
      expect(await response.json()).toEqual({
        result: {
          id: expectedId,
          enAudioContent: 'AQID',
          enAudioMimeType: 'audio/mpeg',
        },
      });
    }
    expect(get).toHaveBeenCalledWith(`voice:${expectedId}`, 'json');
    if (cacheState === 'hit') {
      expect(synthesizeSpeech).not.toHaveBeenCalled();
      expect(writeTtsCache).toHaveBeenCalledWith(
        expect.objectContaining({
          id: expectedAudioId,
          enAudioContent: 'AQID',
        }),
        env
      );
    } else {
      expect(synthesizeSpeech).toHaveBeenCalledTimes(2);
      expect(synthesizeSpeech).toHaveBeenCalledWith({
        apiKey: 'test',
        languageCode: 'en',
        voiceName: 'jv41DhCf464zw0TI7I1w',
        text: 'Keisei, Seibu, Mine, Takamine, Minezaki.',
        opts: { responseFormat: 'mp3' },
      });
      expect(writeTtsCache).toHaveBeenCalledWith(
        expect.objectContaining({
          id: expectedAudioId,
          voiceEn: 'jv41DhCf464zw0TI7I1w',
          textEn: 'Keisei, Seibu, Mine, Takamine, Minezaki.',
        }),
        env
      );
    }
  }
);

it('changes the cache ID by English dictionary version only for requests containing English', async () => {
  const env = {
    ELEVENLABS_API_KEY: 'test',
    TTS_JA_VOICE_ID: 'ja',
    AI: { run: jest.fn().mockResolvedValue({ text: '次は' }) },
    TTS_EN_DICTIONARY_ID: 'stations',
    TTS_EN_DICTIONARY_VERSION_ID: 'v1',
    TTS_KV: {
      get: async (key: string) =>
        key === 'config:tts' ? { provider: 'elevenlabs' } : null,
    },
  };
  const request = async (textEn: string) => {
    const response = await handleTts(
      new Request('https://example.com/tts', {
        method: 'POST',
        body: JSON.stringify({ data: { textJa: '次は', textEn } }),
      }),
      env as unknown as Env,
      { waitUntil: jest.fn() } as unknown as ExecutionContext
    );
    return ((await response.json()) as { result: { id: string } }).result.id;
  };
  const ja = await request('');
  const both = await request('Mine');
  env.TTS_EN_DICTIONARY_VERSION_ID = 'v2';
  expect(await request('')).toBe(ja);
  expect(await request('Mine')).not.toBe(both);
  const englishDictionaries = jest
    .mocked(synthesizeSpeech)
    .mock.calls.filter(([params]) => params.languageCode === 'en')
    .map(([params]) => params.dictionary);
  expect(englishDictionaries).toEqual([
    { pronunciationDictionaryId: 'stations', versionId: 'v1' },
    { pronunciationDictionaryId: 'stations', versionId: 'v2' },
  ]);
  env.TTS_EN_DICTIONARY_VERSION_ID = '';
  await expect(request('Mine')).rejects.toThrow('must be configured together');
});

it.each([
  ['通勤電車の次は前場所です', false, 'repeated the delivery instruction'],
  ['つうきんでんしゃの次は前橋です', true, 'repeated the delivery instruction'],
  ['次は前橋です。次は前橋です。', true, 'repeated the next-stop introduction'],
  ['次は次は前橋です', false, 'repeated the next-stop introduction'],
  ['次は次は前橋です', true, 'repeated the next-stop introduction'],
] as const)(
  'checks regenerated Japanese audio before delivery (%s, second leak: %s)',
  async (leaked, secondLeak, reason) => {
    const run = jest
      .fn()
      .mockResolvedValueOnce({ text: leaked })
      .mockResolvedValueOnce({
        text: secondLeak ? leaked : '次は、前場所です。',
      });
    const synth = jest.mocked(synthesizeSpeech);
    synth
      .mockResolvedValueOnce({ audioContent: 'AAAA', mimeType: 'audio/mpeg' })
      .mockResolvedValueOnce({ audioContent: 'BBBB', mimeType: 'audio/mpeg' });
    const req = new Request('https://example.com/tts', {
      method: 'POST',
      body: JSON.stringify({ data: { textJa: '次はマエバシです。' } }),
    });
    const env = {
      AI: { run },
      TTS_KV: {
        get: async (key: string) =>
          key === 'config:tts' ? { provider: 'elevenlabs' } : null,
      },
      ELEVENLABS_API_KEY: 'test',
      TTS_JA_VOICE_ID: 'ja',
    } as unknown as Env;
    const response = handleTts(req, env, {
      waitUntil: jest.fn(),
    } as unknown as ExecutionContext);
    if (secondLeak) {
      await expect(response).rejects.toThrow(reason);
      expect(writeTtsCache).not.toHaveBeenCalled();
    } else {
      expect(await (await response).json()).toMatchObject({
        result: { jaAudioContent: 'BBBB' },
      });
      expect(writeTtsCache).toHaveBeenCalledWith(
        expect.objectContaining({ jaAudioContent: 'BBBB' }),
        env
      );
    }
    expect(run.mock.calls.map(([, input]) => input.audio)).toEqual([
      'AAAA',
      'BBBB',
    ]);
    expect(synth).toHaveBeenCalledTimes(2);
  }
);

it('switches providers after config expiry and reuses only the selected provider cache', async () => {
  const clock = jest.spyOn(Date, 'now');
  let now = Date.now() + 300001;
  clock.mockImplementation(() => now);
  try {
    let provider: string | undefined;
    const entries = new Map<string, { pathJa: string; pathEn: string }>();
    const env = {
      GOOGLE_TTS_SA_KEY: 'service-account',
      TTS_EN_DICTIONARY_ID: 'eleven-only',
      TTS_KV: {
        get: async (key: string) =>
          key === 'config:tts' ? { provider } : entries.get(key),
      },
      TTS_BUCKET: {
        get: async () => ({ arrayBuffer: async () => Uint8Array.of(1).buffer }),
      },
    };
    jest
      .mocked(synthesizeGoogleSpeech)
      .mockResolvedValue({ audioContent: 'AQ==', mimeType: 'audio/mpeg' });
    const request = async () => {
      const response = await handleTts(
        new Request('https://example.com/tts', {
          method: 'POST',
          body: JSON.stringify({
            data: {
              textJa: '次は',
              textEn: 'Keisei-Ueno, Seibu, Mine, Takamine, Minezaki, Seibuen.',
            },
          }),
        }),
        env as unknown as Env,
        { waitUntil: jest.fn() } as unknown as ExecutionContext
      );
      return ((await response.json()) as { result: { id: string } }).result;
    };
    const google = await request();
    const legacyGoogleId = await computeId({
      model: 'google-cloud-tts',
      jaVoiceName: 'ja-JP-Standard-B',
      enVoiceName: 'en-US-Standard-G',
      textJa: '次は',
      textEn:
        'Kay-say-ueno, Say-boo, Me-nay, Taka-me-nay, Me-nay-zaki, Seibuen.',
      responseFormat: 'mp3',
      speed: null,
      pitch: null,
    });
    expect(google).toEqual({
      id: legacyGoogleId,
      jaAudioContent: 'AQ==',
      jaAudioMimeType: 'audio/mpeg',
      enAudioContent: 'AQ==',
      enAudioMimeType: 'audio/mpeg',
    });
    for (const [languageCode, voiceName, text] of [
      ['ja-JP', 'ja-JP-Standard-B', '次は'],
      [
        'en-US',
        'en-US-Standard-G',
        'Kay-say-ueno, Say-boo, Me-nay, Taka-me-nay, Me-nay-zaki, Seibuen.',
      ],
    ]) {
      expect(synthesizeGoogleSpeech).toHaveBeenCalledWith({
        saKeyJson: 'service-account',
        languageCode,
        voiceName,
        text,
        opts: { responseFormat: 'mp3' },
      });
    }
    expect(writeTtsCache).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'google-cloud-tts', textJa: '次は' }),
      env
    );
    entries.set(`voice:${google.id}`, { pathJa: 'ja.mp3', pathEn: 'en.mp3' });
    provider = 'elevenlabs';
    now += 300001;
    await expect(request()).rejects.toThrow(
      'ELEVENLABS_API_KEY is not configured'
    );
    Object.assign(env, {
      ELEVENLABS_API_KEY: 'test',
      TTS_JA_VOICE_ID: 'ja',
      TTS_EN_DICTIONARY_ID: '',
      AI: { run: async () => ({ text: '次は' }) },
    });
    expect((await request()).id).not.toBe(google.id);
    expect(synthesizeSpeech).toHaveBeenCalledTimes(2);
    expect(synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        languageCode: 'en',
        text: 'Keisei-ueno, Seibu, Mine, Takamine, Minezaki, Seibuen.',
      })
    );
    now += 300001;
    provider = 'google';
    expect(await request()).toEqual(google);
    expect(synthesizeGoogleSpeech).toHaveBeenCalledTimes(2);
    Object.assign(env, { GOOGLE_TTS_SA_KEY: undefined });
    await expect(request()).rejects.toThrow(
      'GOOGLE_TTS_SA_KEY is not configured'
    );
  } finally {
    clock.mockRestore();
  }
});

it.each(['elevenlabs', 'google'] as const)(
  'reuses each language across request combinations and a failed sibling with %s',
  async (provider) => {
    const kv = new Map<string, string>();
    const objects = new Map<string, Uint8Array>();
    const writes: Promise<void>[] = [];
    const env = {
      GOOGLE_TTS_SA_KEY: 'service-account',
      ELEVENLABS_API_KEY: 'test',
      TTS_JA_VOICE_ID: 'ja',
      TTS_EN_DICTIONARY_ID: 'dict',
      TTS_EN_DICTIONARY_VERSION_ID: 'v1',
      AI: { run: jest.fn().mockResolvedValue({ text: '次は' }) },
      TTS_KV: {
        get: async (key: string) =>
          key === 'config:tts'
            ? { provider }
            : JSON.parse(kv.get(key) ?? 'null'),
        put: async (key: string, value: string) => kv.set(key, value),
      },
      TTS_BUCKET: {
        get: async (key: string) =>
          objects.has(key)
            ? { arrayBuffer: async () => objects.get(key)?.buffer }
            : null,
        put: async (key: string, value: Uint8Array) => objects.set(key, value),
      },
    };
    jest
      .mocked(writeTtsCache)
      .mockImplementation(jest.requireActual('../lib/ttsCache').writeTtsCache);
    const request = async (textJa: string, textEn: string) => {
      try {
        return await handleTts(
          new Request('https://example.com/tts', {
            method: 'POST',
            body: JSON.stringify({ data: { textJa, textEn } }),
          }),
          env as unknown as Env,
          {
            waitUntil: (p: Promise<void>) => writes.push(p),
          } as unknown as ExecutionContext
        );
      } finally {
        await Promise.all(writes);
      }
    };
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + (provider === 'google' ? 2 : 1) * 86400000);
    jest
      .mocked(synthesizeGoogleSpeech)
      .mockResolvedValue({ audioContent: 'AQ==', mimeType: 'audio/mpeg' });
    const synth =
      provider === 'google'
        ? jest.mocked(synthesizeGoogleSpeech)
        : jest.mocked(synthesizeSpeech);
    try {
      await request('次は', 'Mine');
      await request('次は', '');
      await request('', 'Mine');
      expect(synth).toHaveBeenCalledTimes(2);
      env.TTS_EN_DICTIONARY_VERSION_ID = 'v2';
      await request('次は', 'Mine');
      if (provider === 'google') {
        expect(synth).toHaveBeenCalledTimes(2);
        jest
          .mocked(synthesizeGoogleSpeech)
          .mockImplementation(async ({ text }) => {
            if (text === '到着') throw new Error('synthesis failed');
            return { audioContent: 'AQ==', mimeType: 'audio/mpeg' };
          });
      } else {
        expect(synth).toHaveBeenCalledTimes(3);
        env.AI.run.mockRejectedValueOnce(new Error('transcription failed'));
      }
      await expect(request('到着', 'Arriving')).rejects.toThrow(
        provider === 'google' ? 'synthesis failed' : 'transcription failed'
      );
      jest
        .mocked(synthesizeGoogleSpeech)
        .mockResolvedValue({ audioContent: 'AQ==', mimeType: 'audio/mpeg' });
      await request('到着', 'Arriving');
      expect(
        synth.mock.calls.filter(([p]) => p.text === 'Arriving')
      ).toHaveLength(1);
      expect(synth.mock.calls.filter(([p]) => p.text === '到着')).toHaveLength(
        2
      );
    } finally {
      jest.restoreAllMocks();
    }
  }
);

it('uses the theme voice for synthesis and cache metadata even for single-language announcements', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 86400000);
  try {
    const env = {
      ELEVENLABS_API_KEY: 'test',
      TTS_JA_VOICE_ID: 'default',
      AI: { run: jest.fn().mockResolvedValue({ text: '次は東京です' }) },
      TTS_KV: {
        get: async (key: string) =>
          key === 'config:tts' ? { provider: 'elevenlabs' } : null,
      },
    } as unknown as Env;
    for (const [text, language, voiceName] of [
      [{ textJa: '次は東京です' }, 'ja', 'default'],
      [{ textEn: 'Next stop Tokyo' }, 'en', 'jv41DhCf464zw0TI7I1w'],
    ] as const) {
      await handleTts(
        new Request('https://example.com/tts', {
          method: 'POST',
          body: JSON.stringify({ data: { theme: 'JR_315', ...text } }),
        }),
        env,
        { waitUntil: jest.fn() } as unknown as ExecutionContext
      );
      expect(synthesizeSpeech).toHaveBeenLastCalledWith(
        expect.objectContaining({ languageCode: language, voiceName })
      );
      expect(writeTtsCache).toHaveBeenLastCalledWith(
        expect.objectContaining(
          language === 'ja' ? { voiceJa: voiceName } : { voiceEn: voiceName }
        ),
        env
      );
    }
  } finally {
    jest.restoreAllMocks();
  }
});
