import { GoogleGenAI, Modality, Type } from '@google/genai';
import { generateVisualDescription as generateVisualDescriptionWithOpenAI } from './openaiService';
import { logger } from '../lib/logger';
import {
  generateTogetherFluxSchnellDataUrlWithMeta,
  type TogetherImageMeta,
} from './togetherImageService';

export interface Scene {
  sceneNumber: number;
  narration: string;
  duration: string;
  durationSeconds: number;
  visualDescription: string;
  imageUrl: string;
}

export interface CharacterReference {
  name: string;
  base64Image: string;
  mimeType: string;
  characteristic?: string;
  context?: string;
}

export type AllCharactersInfo = Array<{
  name: string;
  characteristic?: string;
  context?: string;
}>;

export type ImageGenerationMode = 'standard' | 'economy' | 'economy_realistic';
export type StoryboardGenerationMode = 'standard' | 'no_google';

type SceneWithoutVisuals = Omit<Scene, 'imageUrl' | 'visualDescription'> & {
  visualDescription: string;
};

const PLACEHOLDER_IMAGE_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 112.5'%3E%3Crect width='200' height='112.5' fill='%231f2937'/%3E%3Ctext x='100' y='50' text-anchor='middle' font-family='sans-serif' font-size='10' fill='%23fca5a5'%3EFalha ao gerar a imagem%3C/text%3E%3Ctext x='100' y='65' text-anchor='middle' font-family='sans-serif' font-size='6' fill='%239ca3af'%3EVerifique o console para detalhes.%3C/text%3E%3C/svg%3E";
const MOCK_IMAGE_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 112.5'%3E%3Crect width='200' height='112.5' fill='%230a3b8c'/%3E%3Ctext x='100' y='58' text-anchor='middle' font-family='sans-serif' font-size='10' fill='%23dbeafe'%3EMock Scene%3C/text%3E%3C/svg%3E";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DEFAULT_TEXT_PROVIDER = 'openai';
const OPENAI_TEXT_MODEL = String(process.env.OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
const GOOGLE_TEXT_MODEL = 'gemini-2.5-flash';
const GOOGLE_IMAGEN_MODEL = 'imagen-4.0-generate-001';
const GOOGLE_GEMINI_FLASH_IMAGE_MODEL = 'gemini-2.5-flash-image';
const TOGETHER_IMAGE_MODEL = String(
  process.env.TOGETHER_IMAGE_MODEL || 'black-forest-labs/FLUX.1-schnell'
).trim() || 'black-forest-labs/FLUX.1-schnell';
const TOGETHER_IMAGE_MODEL_REALISTIC = String(
  process.env.TOGETHER_IMAGE_MODEL_REALISTIC || 'Rundiffusion/Juggernaut-Lightning-Flux'
).trim() || 'Rundiffusion/Juggernaut-Lightning-Flux';
const STYLE_MAGIC_PROMPTS: Record<string, string> = {
  'filme realista':
    'cinematic shot, 35mm lens, f/1.8, dramatic lighting, high detail, 8k, movie still',
  fotografia:
    'professional photography, DSLR camera, natural lighting, high dynamic range, ultra realistic, sharp focus, 85mm lens',
  'modern realism':
    'modern realism, contemporary setting, realistic materials, architectural photography style, balanced exposure',
  'close-up':
    'extreme close-up shot, shallow depth of field, sharp facial detail, cinematic lighting, blurred background',
  portrait:
    'professional portrait photography, studio lighting, soft shadows, 85mm lens, detailed face, natural skin tones',
  'desenho animado':
    'modern 2d vector art, clean cartoon style, flat colors, bold outlines, disney inspired',
  'toon shader':
    'toon shading, cel shading style, strong outlines, high contrast shadows, animated film look',
  anime:
    'high quality anime style, vibrant colors, clean lines, Makoto Shinkai aesthetic, studio ghibli inspired',
  'quadrinhos dos eua':
    'american comic book style, bold ink lines, dynamic composition, halftone texture, vibrant superhero colors',
  'noir comic':
    'sin city style, high contrast black and white, dramatic shadows, gritty atmosphere, ink drawing',
  'ink watercolor':
    'ink and watercolor painting, soft brush strokes, textured paper, delicate color blending',
  'pintura a óleo':
    'oil painting, rich brush strokes, textured canvas, classical art style, dramatic lighting',
  'pintura a oleo':
    'oil painting, rich brush strokes, textured canvas, classical art style, dramatic lighting',
  cyberpunk:
    'cyberpunk aesthetic, neon lights, rainy street reflections, futuristic city, teal and orange lighting',
  terror:
    'dark horror atmosphere, cinematic shadows, low key lighting, eerie mood, dramatic contrast',
  'foto assustadora':
    'realistic horror photography, unsettling atmosphere, grainy texture, dim lighting, documentary style',
  bíblico:
    'biblical epic scene, divine light rays, golden hour lighting, majestic composition, renaissance realism',
  biblico:
    'biblical epic scene, divine light rays, golden hour lighting, majestic composition, renaissance realism',
  jurássico:
    'prehistoric jungle, cinematic scale, misty atmosphere, realistic dinosaurs, epic adventure scene',
  jurassico:
    'prehistoric jungle, cinematic scale, misty atmosphere, realistic dinosaurs, epic adventure scene',
  'pré-histórico':
    'prehistoric era, primitive environment, natural earth tones, tribal atmosphere, dramatic sunlight',
  'pré-historico':
    'prehistoric era, primitive environment, natural earth tones, tribal atmosphere, dramatic sunlight',
  'pre-histórico':
    'prehistoric era, primitive environment, natural earth tones, tribal atmosphere, dramatic sunlight',
  'pre-historico':
    'prehistoric era, primitive environment, natural earth tones, tribal atmosphere, dramatic sunlight',
};

type TextProvider = 'google' | 'openai';
type SceneTextProviderUsed = TextProvider | 'external';

const getAiClient = (apiKey: string) => {
  if (!apiKey) {
    throw new Error('API Key não configurada para o usuário.');
  }
  return new GoogleGenAI({ apiKey });
};

function getTextProvider(): TextProvider {
  const provider = String(process.env.TEXT_PROVIDER || DEFAULT_TEXT_PROVIDER).trim().toLowerCase();
  return provider === 'google' ? 'google' : 'openai';
}

function parseSrtTimestamp(timestamp: string): number {
  const parts = timestamp.split(/[:,]/);
  const hours = parseInt(parts[0], 10);
  const minutes = parseInt(parts[1], 10);
  const seconds = parseInt(parts[2], 10);
  const milliseconds = parseInt(parts[3], 10);
  return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000;
}

function parseAndGroupSrt(srtContent: string, maxWordsPerScene: number): SceneWithoutVisuals[] {
  const MAX_PAUSE_SECONDS = 1.5;
  const timedLines: { startTime: number; endTime: number; text: string }[] = [];
  const blocks = srtContent.trim().replace(/\r\n/g, '\n').split(/\n\n+/);

  blocks.forEach((block) => {
    const lines = block.trim().split('\n');
    if (lines.length < 2) return;

    const timeMatch = lines[1]?.match(
      /(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/
    );
    if (!timeMatch) return;

    const text = lines
      .slice(2)
      .join(' ')
      .trim()
      .replace(/<[^>]*>?/gm, '');
    if (!text) return;

    const startTime = parseSrtTimestamp(timeMatch[1]);
    const endTime = parseSrtTimestamp(timeMatch[2]);
    timedLines.push({ startTime, endTime, text });
  });

  if (timedLines.length === 0) return [];

  interface SceneGroup {
    narration: string;
    startTime: number;
    endTime: number;
  }

  const sceneGroups: SceneGroup[] = [];
  let currentSceneNarration = timedLines[0].text;
  let currentSceneStartTime = timedLines[0].startTime;
  let lastLineEndTime = timedLines[0].endTime;

  for (let i = 1; i < timedLines.length; i++) {
    const line = timedLines[i];
    const wordCountSoFar = currentSceneNarration.split(/\s+/).filter(Boolean).length;
    const newWordsCount = line.text.split(/\s+/).filter(Boolean).length;
    const pauseSinceLastLine = line.startTime - lastLineEndTime;

    if (pauseSinceLastLine > MAX_PAUSE_SECONDS || wordCountSoFar + newWordsCount > maxWordsPerScene) {
      sceneGroups.push({
        narration: currentSceneNarration,
        startTime: currentSceneStartTime,
        endTime: lastLineEndTime,
      });

      currentSceneNarration = line.text;
      currentSceneStartTime = line.startTime;
    } else {
      currentSceneNarration += ` ${line.text}`;
    }

    lastLineEndTime = line.endTime;
  }

  sceneGroups.push({
    narration: currentSceneNarration,
    startTime: currentSceneStartTime,
    endTime: lastLineEndTime,
  });

  return sceneGroups.map((group, index) => {
    let durationSeconds: number;

    if (index < sceneGroups.length - 1) {
      durationSeconds = sceneGroups[index + 1].startTime - group.startTime;
    } else {
      durationSeconds = group.endTime - group.startTime;
    }

    const preciseDurationSeconds = Math.max(0.1, durationSeconds);
    const displayDurationSeconds = Math.max(1, Math.round(durationSeconds));

    return {
      sceneNumber: index + 1,
      narration: group.narration,
      duration: `${displayDurationSeconds} segundo${displayDurationSeconds > 1 ? 's' : ''}`,
      durationSeconds: preciseDurationSeconds,
      visualDescription: '',
    };
  });
}

function splitScriptIntoMockScenes(script: string): SceneWithoutVisuals[] {
  const parts = script
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const narrations = parts.length ? parts.slice(0, 4) : [script.trim()].filter(Boolean);
  if (!narrations.length) return [];

  return narrations.map((narration, index) => ({
    sceneNumber: index + 1,
    narration,
    duration: '2 segundos',
    durationSeconds: 2,
    visualDescription: `Mock visual for scene ${index + 1}: ${narration.slice(0, 80)}`,
  }));
}

function buildMockScenes(args: {
  scriptOrSrtContent: string;
  isSrt: boolean;
  pacing: number;
}): Scene[] {
  const { scriptOrSrtContent, isSrt, pacing } = args;
  const sourceScenes = isSrt
    ? parseAndGroupSrt(scriptOrSrtContent, pacing)
    : splitScriptIntoMockScenes(scriptOrSrtContent);

  if (!sourceScenes.length) {
    throw new Error('Falha simulada: conteúdo vazio para geração mock.');
  }

  return sourceScenes.map((scene, index) => ({
    ...scene,
    visualDescription: scene.visualDescription || `Mock visual for scene ${index + 1}`,
    imageUrl: MOCK_IMAGE_URL,
  }));
}

async function splitScriptIntoScenesWithAI(
  script: string,
  targetWordCount: number,
  apiKey: string
): Promise<SceneWithoutVisuals[]> {
  const ai = getAiClient(apiKey);
  const WPM = 150;

  let rulesText = '';
  if (targetWordCount <= 25) {
    rulesText = `
        1. **RITMO FRENÉTICO (SHORTS):** O objetivo são cenas muito curtas e rápidas.
        2. **DIVISÃO GRANULAR:** Divida quase toda sentença em uma nova cena.
        3. **AGRUPAMENTO PROIBIDO:** Evite agrupar sentenças, a menos que sejam fragmentos muito pequenos (menos de 5 palavras).
        `;
  } else if (targetWordCount >= 50) {
    rulesText = `
        1. **RITMO DOCUMENTÁRIO (CALMO):** O objetivo são cenas longas e contemplativas.
        2. **BLOCO NARRATIVO:** Agrupe várias sentenças que formem um pensamento completo ou um parágrafo narrativo.
        3. **EXTENSÃO:** Cada cena deve ter cerca de ${targetWordCount} palavras. Não quebre o texto em frases soltas.
        `;
  } else {
    rulesText = `
        1. **RITMO PADRÃO (YOUTUBE):** O objetivo é um equilíbrio entre dinamismo e compreensão.
        2. **AGRUPAMENTO LÓGICO:** Agrupe 2 ou 3 sentenças curtas que compartilhem o mesmo tópico visual.
        3. **EXTENSÃO:** Tente manter as cenas com cerca de ${targetWordCount} palavras.
        `;
  }

  const prompt = `
        Você é um editor de roteiro de vídeo experiente. Sua tarefa é dividir o roteiro a seguir em múltiplas cenas para um storyboard de vídeo, seguindo estritamente o ritmo solicitado.

        REGRAS DE RITMO SELECIONADO:
        ${rulesText}

        REGRA ABSOLUTA:
        - **NÃO RESUMA OU ALTERE O TEXTO:** Use o texto original do roteiro exatamente como está. Apenas corte e agrupe.

        Saída JSON Esperada:
        {
          "scenes": [
            "Texto da cena 1...",
            "Texto da cena 2..."
          ]
        }

        Agora, aplique essa lógica ao roteiro a seguir. Retorne APENAS o objeto JSON.
        ---
        ${script}
        ---
    `;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.STRING,
              description: 'A narração para uma única cena.',
            },
          },
        },
        required: ['scenes'],
      },
    },
  });

  const jsonStr = response.text?.trim();
  if (!jsonStr) {
    throw new Error('Resposta vazia ao dividir roteiro em cenas.');
  }
  const result = JSON.parse(jsonStr) as { scenes?: string[] };
  const narrations = result.scenes || [];

  if (!narrations.length) {
    throw new Error('A IA não conseguiu dividir o roteiro em cenas. Tente ajustar o texto.');
  }

  return narrations.map((narration, index) => {
    const wordCount = narration.trim().split(/\s+/).filter(Boolean).length;
    const durationSeconds = Math.max(1, Math.round(wordCount / (WPM / 60)));
    return {
      sceneNumber: index + 1,
      narration,
      duration: `${durationSeconds} segundo${durationSeconds > 1 ? 's' : ''}`,
      durationSeconds,
      visualDescription: '',
    };
  });
}

interface VisualDescriptionGenerationResult {
  visualDescription: string;
  usedTextProvider: TextProvider;
  textModel: string;
  fallbackUsed: boolean;
  error: string | null;
}

async function generateVisualDescriptionForScene(
  narration: string,
  allCharactersInfo: AllCharactersInfo,
  apiKey: string,
  openAIApiKey?: string | null,
  openAITextModel?: string | null
): Promise<VisualDescriptionGenerationResult> {
  const textProvider = getTextProvider();
  const resolvedOpenAIModel =
    String(openAITextModel || OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
  let openAIFallbackReason: string | null = null;

  if (textProvider === 'openai') {
    if (typeof openAIApiKey === 'string' && openAIApiKey.trim().length > 0) {
      try {
        const visualDescription = await generateVisualDescriptionWithOpenAI({
          narration,
          allCharactersInfo,
          apiKey: openAIApiKey,
          model: resolvedOpenAIModel,
        });
        return {
          visualDescription,
          usedTextProvider: 'openai',
          textModel: resolvedOpenAIModel,
          fallbackUsed: false,
          error: null,
        };
      } catch (error: any) {
        openAIFallbackReason =
          error?.message ||
          'Falha ao gerar descrição visual com OpenAI. Aplicando fallback para Gemini.';
      }
    } else {
      openAIFallbackReason =
        'OpenAI API Key não configurada para o usuário. Aplicando fallback para Gemini.';
    }
  }

  const ai = getAiClient(apiKey);
  const characterContext = allCharactersInfo
    .map((c) => `- ${c.name}${c.characteristic ? `: ${c.characteristic}` : ''}`)
    .join('\n');

  const charactersInScene = allCharactersInfo.filter(
    (c) => new RegExp(`\\b${c.name}\\b`, 'i').test(narration) && c.characteristic
  );

  const specificInstructions = charactersInScene
    .map(
      (c) =>
        `When describing ${c.name}, you MUST include this visual trait: "${c.characteristic}".`
    )
    .join(' ');

  const prompt = `
    You are an expert in visual prompting for storyboard image generation. Create an **objective and detailed visual description** for the scene based on the provided narration. The description must be concrete and avoid abstract or subjective wording.

    Defined Characters and Traits:
    ${characterContext || 'None'}

    RULES:
    1. **Visual-only focus:** Describe what is visible in the scene, including:
       * Framing (close-up, medium shot, wide shot)
       * Lighting
       * Color palette
       * Action / expression
       * Environment / setting
    2. **Avoid subjectivity:** Do NOT use abstract adjectives like "epic", "dramatic", "emotional", "impactful". Describe concrete visual elements instead.
    3. **Character consistency:** If a defined character is mentioned or implied, use their exact name (e.g. "${allCharactersInfo.length > 0 ? allCharactersInfo[0].name : 'CHARACTER'}") and include known traits.
    4. **Length:** 40 to 70 words.
    5. **Output format:** Return only the visual description, no intro text.
    6. **Language:** Write the visual description strictly in English.

    ${specificInstructions ? `IMPORTANT ADDITIONAL RULES:\n${specificInstructions}` : ''}

    Scene Narration:
    ---
    "${narration}"
    ---
  `;

  try {
    const response = await ai.models.generateContent({
      model: GOOGLE_TEXT_MODEL,
      contents: prompt,
    });
    const text = response.text?.trim();

    if (text) {
      return {
        visualDescription: text,
        usedTextProvider: 'google',
        textModel: GOOGLE_TEXT_MODEL,
        fallbackUsed: !!openAIFallbackReason,
        error: openAIFallbackReason,
      };
    }

    return {
      visualDescription: `A cinematic scene showing: ${narration}`,
      usedTextProvider: 'google',
      textModel: GOOGLE_TEXT_MODEL,
      fallbackUsed: true,
      error: openAIFallbackReason || 'Resposta vazia do Google ao gerar descrição visual.',
    };
  } catch (error: any) {
    return {
      visualDescription: `A cinematic scene showing: ${narration}`,
      usedTextProvider: 'google',
      textModel: GOOGLE_TEXT_MODEL,
      fallbackUsed: true,
      error:
        openAIFallbackReason ||
        error?.message ||
        'Falha ao gerar descrição visual com Google.',
    };
  }
}

const DEFAULT_IMAGE_GENERATION_MODE: ImageGenerationMode = 'standard';
const DEFAULT_STORYBOARD_GENERATION_MODE: StoryboardGenerationMode = 'standard';

function normalizeImageGenerationMode(value: unknown): ImageGenerationMode {
  if (value === 'economy_realistic') return 'economy_realistic';
  return value === 'economy' ? 'economy' : 'standard';
}

function normalizeStoryboardGenerationMode(value: unknown): StoryboardGenerationMode {
  return value === 'no_google' ? 'no_google' : 'standard';
}

function resolveStyleMagicPrompt(styleName: string) {
  const normalizedStyleName = String(styleName || '').trim().toLocaleLowerCase('pt-BR');
  return STYLE_MAGIC_PROMPTS[normalizedStyleName] || '';
}

const TOGETHER_PROMPT_TARGET_MAX_CHARS = 2800;
const TOGETHER_PROMPT_HARD_MAX_CHARS = 3000;
const TOGETHER_PROMPT_MIN_CHARS = 2;
const TOGETHER_PROMPT_MIN_FALLBACK =
  'Cinematic, high quality. ESTILO: cinematic. CENA: cinematic scene.';

type TogetherPromptBuildResult = {
  prompt: string;
  originalPrompt: string;
  originalLength: number;
  finalLength: number;
  compacted: boolean;
};

function normalizePromptText(value: unknown) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncatePromptAtWordBoundary(value: string, maxChars: number) {
  if (value.length <= maxChars) return value;
  const sliced = value.slice(0, maxChars);
  const boundary = sliced.lastIndexOf(' ');
  if (boundary > Math.floor(maxChars * 0.6)) {
    return sliced.slice(0, boundary).trim();
  }
  return sliced.trim();
}

function ensurePromptBounds(value: string, maxChars = TOGETHER_PROMPT_HARD_MAX_CHARS) {
  let normalized = normalizePromptText(value);
  if (!normalized) return '';

  if (normalized.length > maxChars) {
    normalized = truncatePromptAtWordBoundary(normalized, maxChars);
  }

  if (normalized.length < TOGETHER_PROMPT_MIN_CHARS) {
    return TOGETHER_PROMPT_MIN_FALLBACK;
  }

  return normalized;
}

function appendPromptSegmentWithinBudget(base: string, segment: string, budget: number) {
  const normalizedBase = normalizePromptText(base);
  const normalizedSegment = normalizePromptText(segment);
  if (!normalizedSegment) return normalizedBase;

  const fullCandidate = normalizePromptText(`${normalizedBase} ${normalizedSegment}`);
  if (fullCandidate.length <= budget) return fullCandidate;

  if (!normalizedBase) {
    return truncatePromptAtWordBoundary(normalizedSegment, budget);
  }

  const remaining = budget - normalizedBase.length - 1;
  if (remaining < 12) return normalizedBase;

  const truncatedSegment = truncatePromptAtWordBoundary(normalizedSegment, remaining);
  return normalizePromptText(`${normalizedBase} ${truncatedSegment}`);
}

function buildTogetherPromptSafe(args: {
  imageStyle: string;
  scenePrompt: string;
  characteristicsInstruction: string;
  restrictionPrompt: string;
}): TogetherPromptBuildResult {
  const prefixSegment = 'Cinematic, high quality.';
  const styleSegment = `ESTILO: ${normalizePromptText(args.imageStyle) || 'cinematic'}.`;
  const sceneSegment = `CENA: ${normalizePromptText(args.scenePrompt)}.`;
  const detailsSegment = args.characteristicsInstruction
    ? `DETALHES: ${normalizePromptText(args.characteristicsInstruction)}.`
    : '';
  const restrictionsSegment = args.restrictionPrompt
    ? `REGRAS NEGATIVAS/RESTRICOES: ${normalizePromptText(args.restrictionPrompt)}.`
    : '';

  const originalPrompt = ensurePromptBounds(
    [prefixSegment, styleSegment, sceneSegment, detailsSegment, restrictionsSegment].join(' ')
  );
  const originalLength = originalPrompt.length;

  let prompt = '';
  prompt = appendPromptSegmentWithinBudget(prompt, prefixSegment, TOGETHER_PROMPT_TARGET_MAX_CHARS);
  prompt = appendPromptSegmentWithinBudget(prompt, styleSegment, TOGETHER_PROMPT_TARGET_MAX_CHARS);
  prompt = appendPromptSegmentWithinBudget(prompt, sceneSegment, TOGETHER_PROMPT_TARGET_MAX_CHARS);
  prompt = appendPromptSegmentWithinBudget(prompt, detailsSegment, TOGETHER_PROMPT_TARGET_MAX_CHARS);
  prompt = appendPromptSegmentWithinBudget(
    prompt,
    restrictionsSegment,
    TOGETHER_PROMPT_TARGET_MAX_CHARS
  );

  prompt = ensurePromptBounds(prompt);
  if (!prompt) {
    prompt = TOGETHER_PROMPT_MIN_FALLBACK;
  }

  const finalLength = prompt.length;
  return {
    prompt,
    originalPrompt,
    originalLength,
    finalLength,
    compacted: finalLength < originalLength,
  };
}

type ImageProviderUsed =
  | 'google_imagen4'
  | 'google_gemini_flash_image'
  | 'together_flux_schnell'
  | 'together_juggernaut_lightning_flux';

type TogetherProviderConfig = {
  providerUsed: 'together_flux_schnell' | 'together_juggernaut_lightning_flux';
  imageModel: string;
};

function resolveTogetherProviderConfig(mode: ImageGenerationMode): TogetherProviderConfig {
  if (mode === 'economy_realistic') {
    return {
      providerUsed: 'together_juggernaut_lightning_flux',
      imageModel: TOGETHER_IMAGE_MODEL_REALISTIC,
    };
  }

  return {
    providerUsed: 'together_flux_schnell',
    imageModel: TOGETHER_IMAGE_MODEL,
  };
}

function logSceneGenerationEvent(args: {
  sceneNumber?: number;
  usedTextProvider: SceneTextProviderUsed;
  usedImageProvider: ImageProviderUsed | 'placeholder';
  model: string;
  fallbackUsed: boolean;
  latencyMs: number;
  error?: string | null;
}) {
  logger.info(
    {
      event: 'scene_gen',
      sceneNumber: args.sceneNumber ?? null,
      usedTextProvider: args.usedTextProvider,
      usedImageProvider: args.usedImageProvider,
      model: args.model,
      latencyMs: args.latencyMs,
      fallbackUsed: args.fallbackUsed,
      error: args.error || null,
    },
    'scene_gen'
  );
}

function getTogetherMetaFromError(error: any): Partial<TogetherImageMeta> | null {
  if (!error || typeof error !== 'object') return null;
  const meta = (error as any).togetherMeta;
  if (!meta || typeof meta !== 'object') return null;
  return meta as Partial<TogetherImageMeta>;
}

function validateSceneImageUrl(imageUrl: unknown, sceneNumber?: number, provider?: string): string {
  const normalized = typeof imageUrl === 'string' ? imageUrl.trim() : '';
  if (!normalized) {
    const sceneSuffix =
      typeof sceneNumber === 'number' ? ` da cena ${sceneNumber}` : '';
    const providerSuffix = provider ? ` (${provider})` : '';
    throw new Error(`Geração sem imageUrl${sceneSuffix}${providerSuffix}.`);
  }
  return normalized;
}

async function generateImageWithGoogleImagen4(
  ai: GoogleGenAI,
  basePrompt: string
): Promise<string> {
  const response = await ai.models.generateImages({
    model: GOOGLE_IMAGEN_MODEL,
    prompt: `Cinematic, high quality. ${basePrompt}`,
    config: {
      numberOfImages: 1,
      outputMimeType: 'image/jpeg',
      aspectRatio: '16:9',
    },
  });
  if (response.generatedImages && response.generatedImages.length > 0) {
    const imageBytes = response.generatedImages[0]?.image?.imageBytes;
    if (imageBytes) {
      return `data:image/jpeg;base64,${imageBytes}`;
    }
  }

  throw new Error('A geração de imagem padrão falhou.');
}

async function generateImageWithGoogleGeminiFlashImage(
  ai: GoogleGenAI,
  args: {
    visualDescription: string;
    imageStyle: string;
    restrictionText: string;
    relevantCharacters: CharacterReference[];
  }
): Promise<string> {
  const imageParts = args.relevantCharacters.map((char) => ({
    inlineData: {
      data: char.base64Image,
      mimeType: char.mimeType,
    },
  }));

  const characterInstruction = args.relevantCharacters
    .map(
      (c) => `
    [REFERÊNCIA DE IDENTIDADE: ${c.name}]
    - Use esta imagem APENAS como referência para: Rosto, Cabelo, Roupas e Identidade.
    - IGNORE COMPLETAMENTE: A pose, o fundo, a iluminação e o ângulo da câmera desta imagem de referência.
    - O personagem deve ser adaptado para a nova cena, assumindo a pose e a ação descritas.
    ${c.characteristic ? `- Detalhe Visual: "${c.characteristic}"` : ''}
    ${c.context ? `- Contexto: "${c.context}"` : ''}
    `
    )
    .join('\n');

  const textPrompt = `
    TAREFA: Gere uma nova imagem cinematográfica (Proporção 16:9).

    1. DESCRIÇÃO DA CENA (PRIORIDADE MÁXIMA PARA COMPOSIÇÃO E AÇÃO):
    "${args.visualDescription}"

    2. INSTRUÇÕES DE PERSONAGEM (MANTENHA IDENTIDADE, MUDE A POSE):
    ${characterInstruction}

    3. ESTILO E REGRAS:
    - Estilo Visual: ${args.imageStyle}
    - NÃO copie a composição estática das imagens de referência. Crie uma composição nova baseada na Descrição da Cena.
    - Integre os personagens no ambiente de forma natural.
    ${args.restrictionText}
  `;

  const parts = [...imageParts, { text: textPrompt }];

  const response = await ai.models.generateContent({
    model: GOOGLE_GEMINI_FLASH_IMAGE_MODEL,
    contents: { parts },
    config: {
      responseModalities: [Modality.IMAGE, Modality.TEXT],
    },
  });

  const imagePart = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (imagePart?.inlineData) {
    return `data:${imagePart.inlineData.mimeType};base64,${imagePart.inlineData.data}`;
  }

  const textPart = response.candidates?.[0]?.content?.parts?.find((p) => p.text);
  const reason = textPart?.text
    ? `Resposta do modelo: "${textPart.text}"`
    : 'O modelo não retornou uma imagem.';
  throw new Error(`A geração da imagem falhou. ${reason}`);
}

interface SceneImageGenerationResult {
  imageUrl: string;
  usedImageProvider: ImageProviderUsed;
  imageModel: string;
  fallbackUsed: boolean;
  error: string | null;
}

async function generateImageForScene(
  visualDescription: string,
  characterReferences: CharacterReference[],
  allCharactersInfo: AllCharactersInfo,
  imageStyle: string,
  restrictionPrompt: string,
  apiKey: string,
  imageGenerationMode: ImageGenerationMode = DEFAULT_IMAGE_GENERATION_MODE,
  togetherApiKey?: string | null,
  sceneNumber?: number,
  generationMode: StoryboardGenerationMode = DEFAULT_STORYBOARD_GENERATION_MODE
): Promise<SceneImageGenerationResult> {
  const hasGoogleApiKey = typeof apiKey === 'string' && apiKey.trim().length > 0;
  const hasTogetherApiKey = typeof togetherApiKey === 'string' && togetherApiKey.trim().length > 0;
  const isDocumentaryMode = allCharactersInfo.length === 0;
  const requestedGenerationMode = normalizeStoryboardGenerationMode(generationMode);
  // Safety net: if Google key is missing, force no_google behavior even if caller forgets to send the mode.
  const resolvedGenerationMode: StoryboardGenerationMode =
    requestedGenerationMode === 'no_google' || !hasGoogleApiKey ? 'no_google' : 'standard';

  const effectiveCharacterReferences =
    resolvedGenerationMode === 'no_google' || isDocumentaryMode ? [] : characterReferences;

  const relevantCharacters = effectiveCharacterReferences.filter((char) =>
    new RegExp(`\\b${char.name}\\b`, 'i').test(visualDescription)
  );

  const allCharsInDescriptionWithTraits = isDocumentaryMode
    ? []
    : allCharactersInfo.filter(
        (char) =>
          (char.characteristic || char.context) &&
          new RegExp(`\\b${char.name}\\b`, 'i').test(visualDescription)
      );

  const characteristicsInstruction = allCharsInDescriptionWithTraits
    .map((char) => {
      let text = `Para o personagem ${char.name}:`;
      if (char.characteristic) text += ` característica física obrigatória: "${char.characteristic}".`;
      if (char.context) text += ` papel/contexto: "${char.context}".`;
      return text;
    })
    .join(' ');

  const normalizedRestrictionPrompt = normalizePromptText(restrictionPrompt);
  const restrictionText = normalizedRestrictionPrompt
    ? ` REGRAS NEGATIVAS/RESTRIÇÕES: ${normalizedRestrictionPrompt}`
    : '';
  const styleMagicPrompt = resolveStyleMagicPrompt(imageStyle);
  const scenePrompt = styleMagicPrompt ? `[${styleMagicPrompt}] ${visualDescription}` : visualDescription;
  const basePrompt = `ESTILO: ${imageStyle}. CENA: ${scenePrompt}. DETALHES: ${characteristicsInstruction}${restrictionText}`;
  const togetherPrompt = buildTogetherPromptSafe({
    imageStyle,
    scenePrompt,
    characteristicsInstruction,
    restrictionPrompt: normalizedRestrictionPrompt,
  });
  const resolvedMode = normalizeImageGenerationMode(imageGenerationMode);
  const togetherProviderConfig = resolveTogetherProviderConfig(resolvedMode);

  if (resolvedGenerationMode === 'no_google') {
    if (!hasTogetherApiKey) {
      throw new Error(
        'Modo no_google ativo, mas Together API Key não está configurada para gerar imagens sem Google.'
      );
    }

    let togetherResult;
    try {
      togetherResult = await generateTogetherFluxSchnellDataUrlWithMeta({
        apiKey: togetherApiKey!,
        prompt: togetherPrompt.prompt,
        width: 1280,
        height: 720,
        model: togetherProviderConfig.imageModel,
      });
    } catch (error: any) {
      const togetherMeta = getTogetherMetaFromError(error);
      const togetherError = error?.message || 'Falha desconhecida no Together.';
      logger.error(
        {
          event: 'scene_image_together',
          sceneNumber: sceneNumber ?? null,
          providerUsed: togetherProviderConfig.providerUsed,
          responseStatus:
            typeof togetherMeta?.responseStatus === 'number'
              ? togetherMeta.responseStatus
              : null,
          mimeType:
            typeof togetherMeta?.mimeType === 'string' ? togetherMeta.mimeType : null,
          base64Size:
            typeof togetherMeta?.base64Size === 'number' ? togetherMeta.base64Size : null,
          promptLengthOriginal: togetherPrompt.originalLength,
          promptLengthFinal:
            typeof togetherMeta?.promptLength === 'number'
              ? togetherMeta.promptLength
              : togetherPrompt.finalLength,
          promptCompacted:
            typeof togetherMeta?.promptCompacted === 'boolean'
              ? togetherMeta.promptCompacted
              : togetherPrompt.compacted,
          error: togetherError,
        },
        'scene_image_together_failed'
      );
      throw new Error(
        `Falha ao gerar imagem com Together sem fallback disponível (scene ${sceneNumber ?? 'n/a'}): ${togetherError}`
      );
    }
    const imageUrl = validateSceneImageUrl(
      togetherResult.dataUrl,
      sceneNumber,
      togetherProviderConfig.providerUsed
    );
    logger.info(
      {
        event: 'scene_image_together',
        sceneNumber: sceneNumber ?? null,
        providerUsed: togetherProviderConfig.providerUsed,
        responseStatus: togetherResult.meta.responseStatus,
        mimeType: togetherResult.meta.mimeType,
        base64Size: togetherResult.meta.base64Size,
        promptLengthOriginal: togetherPrompt.originalLength,
        promptLengthFinal: togetherResult.meta.promptLength,
        promptCompacted: togetherResult.meta.promptCompacted,
        imageUrlIsDataUrl: imageUrl.startsWith('data:'),
      },
      'scene_image_together_generated'
    );

    return {
      imageUrl,
      usedImageProvider: togetherProviderConfig.providerUsed,
      imageModel: togetherProviderConfig.imageModel,
      fallbackUsed: false,
      error: null,
    };
  }

  // Regra fixa: com referência relevante de personagem, manter Gemini Flash Image.
  if (relevantCharacters.length > 0) {
    if (!hasGoogleApiKey) {
      throw new Error(
        'Google API Key não configurada para geração com referência de personagem.'
      );
    }

    const ai = getAiClient(apiKey);
    const imageUrl = validateSceneImageUrl(
      await generateImageWithGoogleGeminiFlashImage(ai, {
        visualDescription: scenePrompt,
        imageStyle,
        restrictionText,
        relevantCharacters,
      }),
      sceneNumber,
      'google_gemini_flash_image'
    );
    return {
      imageUrl,
      usedImageProvider: 'google_gemini_flash_image',
      imageModel: GOOGLE_GEMINI_FLASH_IMAGE_MODEL,
      fallbackUsed: false,
      error: null,
    };
  }

  if (resolvedMode !== 'standard' && hasTogetherApiKey) {
    try {
      const togetherResult = await generateTogetherFluxSchnellDataUrlWithMeta({
        apiKey: togetherApiKey!,
        prompt: togetherPrompt.prompt,
        width: 1280,
        height: 720,
        model: togetherProviderConfig.imageModel,
      });
      const imageUrl = validateSceneImageUrl(
        togetherResult.dataUrl,
        sceneNumber,
        togetherProviderConfig.providerUsed
      );
      logger.info(
        {
          event: 'scene_image_together',
          sceneNumber: sceneNumber ?? null,
          providerUsed: togetherProviderConfig.providerUsed,
          responseStatus: togetherResult.meta.responseStatus,
          mimeType: togetherResult.meta.mimeType,
          base64Size: togetherResult.meta.base64Size,
          promptLengthOriginal: togetherPrompt.originalLength,
          promptLengthFinal: togetherResult.meta.promptLength,
          promptCompacted: togetherResult.meta.promptCompacted,
          imageUrlIsDataUrl: imageUrl.startsWith('data:'),
        },
        'scene_image_together_generated'
      );
      return {
        imageUrl,
        usedImageProvider: togetherProviderConfig.providerUsed,
        imageModel: togetherProviderConfig.imageModel,
        fallbackUsed: false,
        error: null,
      };
    } catch (error: any) {
      const togetherError = error?.message || 'Falha desconhecida no Together.';
      const togetherMeta = getTogetherMetaFromError(error);

      logger.error(
        {
          event: 'scene_image_together',
          sceneNumber: sceneNumber ?? null,
          providerUsed: togetherProviderConfig.providerUsed,
          responseStatus:
            typeof togetherMeta?.responseStatus === 'number'
              ? togetherMeta.responseStatus
              : null,
          mimeType:
            typeof togetherMeta?.mimeType === 'string' ? togetherMeta.mimeType : null,
          base64Size:
            typeof togetherMeta?.base64Size === 'number' ? togetherMeta.base64Size : null,
          promptLengthOriginal: togetherPrompt.originalLength,
          promptLengthFinal:
            typeof togetherMeta?.promptLength === 'number'
              ? togetherMeta.promptLength
              : togetherPrompt.finalLength,
          promptCompacted:
            typeof togetherMeta?.promptCompacted === 'boolean'
              ? togetherMeta.promptCompacted
              : togetherPrompt.compacted,
          error: togetherError,
        },
        'scene_image_together_failed'
      );

      if (hasGoogleApiKey) {
        const fallbackImage = validateSceneImageUrl(
          await generateImageWithGoogleImagen4(getAiClient(apiKey), basePrompt),
          sceneNumber,
          'google_imagen4'
        );
        return {
          imageUrl: fallbackImage,
          usedImageProvider: 'google_imagen4',
          imageModel: GOOGLE_IMAGEN_MODEL,
          fallbackUsed: true,
          error: togetherError,
        };
      }

      throw new Error(
        `Falha ao gerar imagem com Together sem fallback disponível (scene ${sceneNumber ?? 'n/a'}): ${togetherError}`
      );
    }
  }

  if (!hasGoogleApiKey) {
    throw new Error(
      'Google API Key não configurada para geração padrão. Use mode no_google com Together.'
    );
  }

  const ai = getAiClient(apiKey);
  const imageUrl = validateSceneImageUrl(
    await generateImageWithGoogleImagen4(ai, basePrompt),
    sceneNumber,
    'google_imagen4'
  );
  return {
    imageUrl,
    usedImageProvider: 'google_imagen4',
    imageModel: GOOGLE_IMAGEN_MODEL,
    fallbackUsed: false,
    error: null,
  };
}

export async function regenerateSceneImage(args: {
  visualDescription: string;
  characterReferences: CharacterReference[];
  allCharactersInfo: AllCharactersInfo;
  imageStyle: string;
  restrictionPrompt: string;
  apiKey: string;
  imageGenerationMode?: ImageGenerationMode;
  generationMode?: StoryboardGenerationMode;
  togetherApiKey?: string | null;
  sceneNumber?: number;
}): Promise<string> {
  await sleep(1000);
  const startedAt = Date.now();

  try {
    const imageResult = await generateImageForScene(
      args.visualDescription,
      args.characterReferences,
      args.allCharactersInfo,
      args.imageStyle,
      args.restrictionPrompt,
      args.apiKey,
      args.imageGenerationMode || DEFAULT_IMAGE_GENERATION_MODE,
      args.togetherApiKey,
      args.sceneNumber,
      args.generationMode || DEFAULT_STORYBOARD_GENERATION_MODE
    );

    const imageUrl = validateSceneImageUrl(
      imageResult.imageUrl,
      args.sceneNumber,
      imageResult.usedImageProvider
    );

    logSceneGenerationEvent({
      sceneNumber: args.sceneNumber,
      usedTextProvider: 'external',
      usedImageProvider: imageResult.usedImageProvider,
      model: imageResult.imageModel,
      latencyMs: Date.now() - startedAt,
      fallbackUsed: imageResult.fallbackUsed,
      error: imageResult.error,
    });

    return imageUrl;
  } catch (error: any) {
    logSceneGenerationEvent({
      sceneNumber: args.sceneNumber,
      usedTextProvider: 'external',
      usedImageProvider: 'placeholder',
      model: 'placeholder',
      latencyMs: Date.now() - startedAt,
      fallbackUsed: true,
      error: error?.message || 'Falha ao regenerar imagem da cena.',
    });
    throw error;
  }
}

export async function generateStoryboard(args: {
  characterReferences: CharacterReference[];
  allCharactersInfo: AllCharactersInfo;
  scriptOrSrtContent: string;
  isSrt: boolean;
  imageStyle: string;
  restrictionPrompt: string;
  delayBetweenScenes: number;
  pacing: number;
  apiKey: string;
  imageGenerationMode?: ImageGenerationMode;
  generationMode?: StoryboardGenerationMode;
  togetherApiKey?: string | null;
  openAIApiKey?: string | null;
  openAITextModel?: string | null;
  onProgress?: (message: string) => void;
}): Promise<Scene[]> {
  const {
    characterReferences,
    allCharactersInfo,
    scriptOrSrtContent,
    isSrt,
    imageStyle,
    restrictionPrompt,
    delayBetweenScenes,
    pacing,
    apiKey,
    imageGenerationMode = DEFAULT_IMAGE_GENERATION_MODE,
    generationMode = DEFAULT_STORYBOARD_GENERATION_MODE,
    togetherApiKey,
    openAIApiKey,
    openAITextModel,
    onProgress,
  } = args;
  const documentaryMode = allCharactersInfo.length === 0;
  const effectiveCharacterReferences = documentaryMode ? [] : characterReferences;

  if (process.env.STORYBOARD_MOCK_MODE === '1') {
    onProgress?.('Modo mock ativo: iniciando geração simulada...');
    await sleep(50);

    if (scriptOrSrtContent.includes('__MOCK_FAIL__')) {
      throw new Error('Falha simulada de geração (mock).');
    }

    const mockScenes = buildMockScenes({ scriptOrSrtContent, isSrt, pacing });
    for (let i = 0; i < mockScenes.length; i++) {
      onProgress?.(`Mock: cena ${i + 1} de ${mockScenes.length} concluída.`);
      await sleep(20);
    }
    onProgress?.('Storyboard mock completo!');
    return mockScenes;
  }

  let scenesWithoutVisuals: SceneWithoutVisuals[];
  if (isSrt) {
    onProgress?.('Processando e agrupando cenas do arquivo .SRT com ritmo ajustado...');
    scenesWithoutVisuals = parseAndGroupSrt(scriptOrSrtContent, pacing);
  } else {
    onProgress?.('Analisando e dividindo o roteiro com IA usando o ritmo selecionado...');
    scenesWithoutVisuals = await splitScriptIntoScenesWithAI(scriptOrSrtContent, pacing, apiKey);
  }

  if (scenesWithoutVisuals.length === 0) {
    const errorMessage = isSrt
      ? 'Nenhuma cena válida foi encontrada no arquivo .SRT. Verifique o formato do arquivo.'
      : 'Nenhuma cena foi identificada no roteiro. A IA pode não ter conseguido processar o texto.';
    throw new Error(errorMessage);
  }

  const completeScenes: Scene[] = [];
  for (let i = 0; i < scenesWithoutVisuals.length; i++) {
    const scene = scenesWithoutVisuals[i];
    const sceneStartedAt = Date.now();
    onProgress?.(`Criando descrição para a cena ${i + 1} de ${scenesWithoutVisuals.length}...`);
    const visualDescriptionResult = await generateVisualDescriptionForScene(
      scene.narration,
      allCharactersInfo,
      apiKey,
      openAIApiKey,
      openAITextModel
    );
    const visualDescription = visualDescriptionResult.visualDescription;

    try {
      onProgress?.(`Gerando imagem para a cena ${i + 1} de ${scenesWithoutVisuals.length}...`);
      const imageResult = await generateImageForScene(
        visualDescription,
        effectiveCharacterReferences,
        allCharactersInfo,
        imageStyle,
        restrictionPrompt,
        apiKey,
        imageGenerationMode,
        togetherApiKey,
        scene.sceneNumber,
        generationMode
      );
      const resolvedImageUrl = validateSceneImageUrl(
        imageResult.imageUrl,
        scene.sceneNumber,
        imageResult.usedImageProvider
      );

      logSceneGenerationEvent({
        sceneNumber: scene.sceneNumber,
        usedTextProvider: visualDescriptionResult.usedTextProvider,
        usedImageProvider: imageResult.usedImageProvider,
        model: `${visualDescriptionResult.textModel} -> ${imageResult.imageModel}`,
        latencyMs: Date.now() - sceneStartedAt,
        fallbackUsed: visualDescriptionResult.fallbackUsed || imageResult.fallbackUsed,
        error: visualDescriptionResult.error || imageResult.error,
      });

      completeScenes.push({
        ...scene,
        visualDescription,
        imageUrl: resolvedImageUrl,
      });
    } catch (error: any) {
      const sceneError =
        error?.message || visualDescriptionResult.error || 'Falha ao gerar imagem da cena.';
      logSceneGenerationEvent({
        sceneNumber: scene.sceneNumber,
        usedTextProvider: visualDescriptionResult.usedTextProvider,
        usedImageProvider: 'placeholder',
        model: visualDescriptionResult.textModel,
        latencyMs: Date.now() - sceneStartedAt,
        fallbackUsed: true,
        error: sceneError,
      });
      onProgress?.(`Falha ao gerar imagem da cena ${scene.sceneNumber}.`);
      throw new Error(`Falha ao gerar imagem da cena ${scene.sceneNumber}: ${sceneError}`);
    }

    if (i < scenesWithoutVisuals.length - 1 && delayBetweenScenes > 0) {
      const waitTimeSec = Math.round(delayBetweenScenes / 1000);
      onProgress?.(
        `Cena ${i + 1} concluída. Pausando por ${waitTimeSec}s para não exceder a cota da API...`
      );
      await sleep(delayBetweenScenes);
    }
  }

  onProgress?.('Storyboard completo!');
  for (const generatedScene of completeScenes) {
    validateSceneImageUrl(
      generatedScene.imageUrl,
      generatedScene.sceneNumber,
      'storyboard_final_validation'
    );
  }
  return completeScenes;
}
