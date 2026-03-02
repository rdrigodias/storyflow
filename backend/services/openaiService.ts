type OpenAICharacterInfo = Array<{
  name: string;
  characteristic?: string;
  context?: string;
}>;

interface GenerateVisualDescriptionArgs {
  narration: string;
  allCharactersInfo: OpenAICharacterInfo;
  apiKey?: string | null;
  model?: string | null;
}

interface OpenAIChatCompletionChoice {
  message?: {
    content?: string | Array<{ type?: string; text?: string }>;
  };
}

interface OpenAIChatCompletionResponse {
  choices?: OpenAIChatCompletionChoice[];
  error?: {
    message?: string;
  };
}

const OPENAI_TEXT_MODEL = String(process.env.OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim();

function getOpenAIApiKey(explicitApiKey?: string | null) {
  const apiKey = String(explicitApiKey || process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY não configurada para geração textual.');
  }
  return apiKey;
}

function getOpenAITextModel(explicitModel?: string | null) {
  const model = String(explicitModel || OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim();
  return model || 'gpt-4o-mini';
}

function buildVisualDescriptionPrompt(narration: string, allCharactersInfo: OpenAICharacterInfo) {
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

  return `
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
}

function extractTextContent(content: string | Array<{ type?: string; text?: string }> | undefined) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';

  return content
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();
}

export async function generateVisualDescription(args: GenerateVisualDescriptionArgs): Promise<string> {
  const apiKey = getOpenAIApiKey(args.apiKey);
  const model = getOpenAITextModel(args.model);
  const prompt = buildVisualDescriptionPrompt(args.narration, args.allCharactersInfo);

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
    }),
  });

  const payload = (await response.json().catch(() => ({}))) as OpenAIChatCompletionResponse;

  if (!response.ok) {
    const reason = payload?.error?.message || `HTTP ${response.status}`;
    throw new Error(`Falha na geração textual com OpenAI: ${reason}`);
  }

  const content = payload?.choices?.[0]?.message?.content;
  const text = extractTextContent(content);
  if (!text) {
    throw new Error('Resposta vazia da OpenAI ao gerar descrição visual.');
  }

  return text;
}
