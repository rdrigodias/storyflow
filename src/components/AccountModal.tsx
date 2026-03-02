import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'lucide-react';

type AccountTab = 'profile' | 'password' | 'apikey';

type AccountProfile = {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  instagram?: string | null;
  avatarUrl?: string | null;
};

interface AccountModalProps {
  isOpen: boolean;
  canClose: boolean;
  initialTab?: AccountTab;
  profile: AccountProfile;
  onClose: () => void;
  onSaveProfile: (payload: {
    firstName: string;
    lastName: string;
    instagram: string;
    avatarUrl: string | null;
  }) => Promise<void>;
  onChangePassword: (payload: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<void>;
  onSaveKey: (apiKey: string) => Promise<void>;
  onDeleteKey: () => Promise<boolean>;
  onLoadApiKeysStatus: () => Promise<{
    hasGoogleApiKey: boolean;
    hasTogetherApiKey: boolean;
    hasOpenAIApiKey: boolean;
    maskedGoogleApiKey: string | null;
    maskedTogetherApiKey: string | null;
    maskedOpenAIApiKey: string | null;
    openaiModel: string;
  }>;
  onSaveTogetherKey: (apiKey: string) => Promise<void>;
  onDeleteTogetherKey: () => Promise<boolean>;
  onSaveOpenAIKey: (apiKey: string, model?: string) => Promise<void>;
  onDeleteOpenAIKey: () => Promise<boolean>;
}

function sanitizeInstagram(value: string) {
  const cleaned = value.trim().replace(/\s+/g, '');
  if (!cleaned) return '';
  return cleaned.startsWith('@') ? cleaned : `@${cleaned}`;
}

function normalizeInstagram(value: string) {
  return sanitizeInstagram(value).replace(/^@/, '');
}

function getProtectedKeyPlaceholder(
  maskedKey: string | null,
  showMaskedKey: boolean,
  emptyPlaceholder: string
) {
  if (!maskedKey) {
    return emptyPlaceholder;
  }

  return showMaskedKey ? maskedKey : '••••••••••••';
}

async function fileToDataUrl(file: File) {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao ler imagem.'));
    reader.readAsDataURL(file);
  });
}

const API_KEY_REGISTRATION_LINKS = [
  {
    provider: 'Google AI Studio',
    url: 'https://aistudio.google.com/app/apikey',
    cta: 'Criar chave',
  },
  {
    provider: 'Together AI',
    url: 'https://api.together.ai/settings/api-keys',
    cta: 'Criar chave',
  },
  {
    provider: 'OpenAI',
    url: 'https://platform.openai.com/api-keys',
    cta: 'Criar chave',
  },
];

const IMAGE_COST_ESTIMATES = [
  {
    providerModel: 'Together AI (Juggernaut Lightning Flux)',
    tier: 'Economico',
    costPerThousand: 'US$ 1,57',
    recommendation: 'Melhor para fotorrealismo rapido.',
  },
  {
    providerModel: 'Together AI (FLUX.1-schnell)',
    tier: 'Premium',
    costPerThousand: 'US$ 2,49',
    recommendation: 'Melhor para detalhes e variacoes de prompt.',
  },
  {
    providerModel: 'Google Imagen 4 Fast',
    tier: 'Padrao',
    costPerThousand: 'US$ 20,00',
    recommendation: 'Boa qualidade com melhor custo no Google.',
  },
  {
    providerModel: 'Google Imagen 4 Standard',
    tier: 'Alta fidelidade',
    costPerThousand: 'US$ 40,00',
    recommendation: 'Maior consistencia visual entre cenas.',
  },
];

const OPENAI_TEXT_COST_ESTIMATES = [
  { volume: '1 cena', usd: 'US$ 0,00009', brl: '~R$ 0,00045' },
  { volume: '10 cenas (1 storyboard)', usd: 'US$ 0,00090', brl: '~R$ 0,00450' },
  { volume: '1.000 cenas', usd: 'US$ 0,09000', brl: '~R$ 0,45000' },
  { volume: '10.000 cenas', usd: 'US$ 0,90000', brl: '~R$ 4,50000' },
];

const OPENAI_TEXT_INPUT_PRICE_PER_MILLION_USD = 0.15;
const OPENAI_TEXT_OUTPUT_PRICE_PER_MILLION_USD = 0.6;

const IMAGE_COST_CALCULATOR_OPTIONS = [
  {
    id: 'together_juggernaut',
    label: 'Together AI (Juggernaut Lightning Flux)',
    costPerImageUsd: 0.00156672,
  },
  {
    id: 'together_flux_schnell',
    label: 'Together AI (FLUX.1-schnell)',
    costPerImageUsd: 0.00248832,
  },
  {
    id: 'google_imagen4_fast',
    label: 'Google Imagen 4 Fast',
    costPerImageUsd: 0.02,
  },
  {
    id: 'google_imagen4_standard',
    label: 'Google Imagen 4 Standard',
    costPerImageUsd: 0.04,
  },
] as const;

function formatUsd(value: number) {
  const abs = Math.abs(value);
  const fractionDigits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

function formatBrl(value: number) {
  const abs = Math.abs(value);
  const fractionDigits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

function sanitizeNumber(value: number, fallback: number, min = 0) {
  if (!Number.isFinite(value)) return fallback;
  if (value < min) return min;
  return value;
}

export function AccountModal({
  isOpen,
  canClose,
  initialTab = 'profile',
  profile,
  onClose,
  onSaveProfile,
  onChangePassword,
  onSaveKey,
  onDeleteKey,
  onLoadApiKeysStatus,
  onSaveTogetherKey,
  onDeleteTogetherKey,
  onSaveOpenAIKey,
  onDeleteOpenAIKey,
}: AccountModalProps) {
  const [activeTab, setActiveTab] = useState<AccountTab>('profile');

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [instagram, setInstagram] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const [keyInput, setKeyInput] = useState('');
  const [togetherKeyInput, setTogetherKeyInput] = useState('');
  const [openAIKeyInput, setOpenAIKeyInput] = useState('');
  const [openAIModelInput, setOpenAIModelInput] = useState('gpt-4o-mini');
  const [simScenes, setSimScenes] = useState(10);
  const [simImagesPerScene, setSimImagesPerScene] = useState(1);
  const [simImageModelId, setSimImageModelId] = useState<
    (typeof IMAGE_COST_CALCULATOR_OPTIONS)[number]['id']
  >('together_juggernaut');
  const [simInputTokensPerScene, setSimInputTokensPerScene] = useState(100);
  const [simOutputTokensPerScene, setSimOutputTokensPerScene] = useState(100);
  const [simUsdToBrlRate, setSimUsdToBrlRate] = useState(5);
  const [showKey, setShowKey] = useState(false);
  const [showTogetherKey, setShowTogetherKey] = useState(false);
  const [showOpenAIKey, setShowOpenAIKey] = useState(false);
  const [loadingApiKeysStatus, setLoadingApiKeysStatus] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [deletingKey, setDeletingKey] = useState(false);
  const [savingTogetherKey, setSavingTogetherKey] = useState(false);
  const [deletingTogetherKey, setDeletingTogetherKey] = useState(false);
  const [savingOpenAIKey, setSavingOpenAIKey] = useState(false);
  const [deletingOpenAIKey, setDeletingOpenAIKey] = useState(false);
  const [hasLoadedApiKeyTab, setHasLoadedApiKeyTab] = useState(false);
  const [hasGoogleApiKeyConfigured, setHasGoogleApiKeyConfigured] = useState(false);
  const [hasTogetherApiKeyConfigured, setHasTogetherApiKeyConfigured] = useState(false);
  const [hasOpenAIApiKeyConfigured, setHasOpenAIApiKeyConfigured] = useState(false);
  const [maskedGoogleApiKey, setMaskedGoogleApiKey] = useState<string | null>(null);
  const [maskedTogetherApiKey, setMaskedTogetherApiKey] = useState<string | null>(null);
  const [maskedOpenAIApiKey, setMaskedOpenAIApiKey] = useState<string | null>(null);

  const [status, setStatus] = useState<{
    kind: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const busy =
    savingProfile ||
    savingPassword ||
    savingKey ||
    deletingKey ||
    savingTogetherKey ||
    deletingTogetherKey ||
    savingOpenAIKey ||
    deletingOpenAIKey ||
    loadingApiKeysStatus;

  const tabs = useMemo(
    () => [
      { id: 'profile' as const, label: 'Meu Perfil' },
      { id: 'password' as const, label: 'Alterar Senha' },
      { id: 'apikey' as const, label: 'Minhas Chaves API' },
    ],
    []
  );

  const selectedImageCostOption =
    IMAGE_COST_CALCULATOR_OPTIONS.find((item) => item.id === simImageModelId) ||
    IMAGE_COST_CALCULATOR_OPTIONS[0];

  const simulatorResult = useMemo(() => {
    const scenes = Math.round(sanitizeNumber(simScenes, 10, 0));
    const imagesPerScene = sanitizeNumber(simImagesPerScene, 1, 0);
    const inputTokensPerScene = sanitizeNumber(simInputTokensPerScene, 100, 0);
    const outputTokensPerScene = sanitizeNumber(simOutputTokensPerScene, 100, 0);
    const usdToBrlRate = sanitizeNumber(simUsdToBrlRate, 5, 0);

    const totalImages = scenes * imagesPerScene;
    const imageCostUsd = totalImages * selectedImageCostOption.costPerImageUsd;

    const totalInputTokens = scenes * inputTokensPerScene;
    const totalOutputTokens = scenes * outputTokensPerScene;
    const textCostUsd =
      (totalInputTokens / 1_000_000) * OPENAI_TEXT_INPUT_PRICE_PER_MILLION_USD +
      (totalOutputTokens / 1_000_000) * OPENAI_TEXT_OUTPUT_PRICE_PER_MILLION_USD;

    const totalUsd = imageCostUsd + textCostUsd;
    const totalBrl = totalUsd * usdToBrlRate;

    return {
      scenes,
      totalImages,
      totalInputTokens,
      totalOutputTokens,
      imageCostUsd,
      textCostUsd,
      totalUsd,
      totalBrl,
    };
  }, [
    selectedImageCostOption.costPerImageUsd,
    simScenes,
    simImagesPerScene,
    simInputTokensPerScene,
    simOutputTokensPerScene,
    simUsdToBrlRate,
  ]);

  useEffect(() => {
    if (!isOpen) return;

    setActiveTab(initialTab);
    setFirstName(profile.firstName || '');
    setLastName(profile.lastName || '');
    setInstagram(sanitizeInstagram(profile.instagram || ''));
    setAvatarUrl(profile.avatarUrl || null);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setKeyInput('');
    setTogetherKeyInput('');
    setOpenAIKeyInput('');
    setOpenAIModelInput('gpt-4o-mini');
    setSimScenes(10);
    setSimImagesPerScene(1);
    setSimImageModelId('together_juggernaut');
    setSimInputTokensPerScene(100);
    setSimOutputTokensPerScene(100);
    setSimUsdToBrlRate(5);
    setShowKey(false);
    setShowTogetherKey(false);
    setShowOpenAIKey(false);
    setLoadingApiKeysStatus(false);
    setSavingKey(false);
    setDeletingKey(false);
    setSavingTogetherKey(false);
    setDeletingTogetherKey(false);
    setSavingOpenAIKey(false);
    setDeletingOpenAIKey(false);
    setSavingProfile(false);
    setSavingPassword(false);
    setHasLoadedApiKeyTab(false);
    setHasGoogleApiKeyConfigured(false);
    setHasTogetherApiKeyConfigured(false);
    setHasOpenAIApiKeyConfigured(false);
    setMaskedGoogleApiKey(null);
    setMaskedTogetherApiKey(null);
    setMaskedOpenAIApiKey(null);
    setStatus(null);
  }, [isOpen, initialTab, profile.firstName, profile.lastName, profile.instagram, profile.avatarUrl]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'apikey' || hasLoadedApiKeyTab) return;

    let cancelled = false;
    const loadProviderStatuses = async () => {
      setLoadingApiKeysStatus(true);
      setStatus(null);
      try {
        const status = await onLoadApiKeysStatus();
        if (cancelled) return;
        setHasGoogleApiKeyConfigured(!!status.hasGoogleApiKey);
        setHasTogetherApiKeyConfigured(!!status.hasTogetherApiKey);
        setHasOpenAIApiKeyConfigured(!!status.hasOpenAIApiKey);
        setMaskedGoogleApiKey(status.maskedGoogleApiKey || null);
        setMaskedTogetherApiKey(status.maskedTogetherApiKey || null);
        setMaskedOpenAIApiKey(status.maskedOpenAIApiKey || null);
        setOpenAIModelInput((status.openaiModel || 'gpt-4o-mini').trim() || 'gpt-4o-mini');
        setHasLoadedApiKeyTab(true);
      } catch (e: any) {
        if (cancelled) return;
        setStatus({ kind: 'error', message: e?.message || 'Falha ao carregar API Key.' });
        // Evita loop de retry automático quando backend não possui rota de status.
        setHasLoadedApiKeyTab(true);
      } finally {
        if (!cancelled) {
          setLoadingApiKeysStatus(false);
        }
      }
    };

    void loadProviderStatuses();
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab, hasLoadedApiKeyTab, onLoadApiKeysStatus]);

  if (!isOpen) return null;

  const handleAvatarPick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setStatus({ kind: 'error', message: 'Selecione uma imagem válida.' });
      return;
    }

    if (file.size > 2 * 1024 * 1024) {
      setStatus({ kind: 'error', message: 'A imagem deve ter no máximo 2MB.' });
      return;
    }

    try {
      const dataUrl = await fileToDataUrl(file);
      setAvatarUrl(dataUrl);
      setStatus({ kind: 'info', message: 'Imagem selecionada. Salve as alterações.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao carregar imagem.' });
    }
  };

  const handleSaveProfile = async () => {
    const cleanFirstName = firstName.trim();
    const cleanLastName = lastName.trim();
    const cleanInstagram = normalizeInstagram(instagram);

    if (!cleanFirstName || !cleanLastName) {
      setStatus({ kind: 'error', message: 'Nome e Sobrenome são obrigatórios.' });
      return;
    }

    setSavingProfile(true);
    setStatus(null);
    try {
      await onSaveProfile({
        firstName: cleanFirstName,
        lastName: cleanLastName,
        instagram: cleanInstagram,
        avatarUrl,
      });
      setInstagram(sanitizeInstagram(cleanInstagram));
      setStatus({ kind: 'success', message: 'Perfil atualizado com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao atualizar perfil.' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword.trim() || !newPassword.trim()) {
      setStatus({ kind: 'error', message: 'Preencha senha atual e nova senha.' });
      return;
    }
    if (newPassword.trim().length < 6) {
      setStatus({ kind: 'error', message: 'A nova senha deve ter pelo menos 6 caracteres.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatus({ kind: 'error', message: 'A confirmação de senha não confere.' });
      return;
    }

    setSavingPassword(true);
    setStatus(null);
    try {
      await onChangePassword({
        currentPassword: currentPassword.trim(),
        newPassword: newPassword.trim(),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setStatus({ kind: 'success', message: 'Senha alterada com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao alterar senha.' });
    } finally {
      setSavingPassword(false);
    }
  };

  const refreshApiKeyStatuses = async () => {
    const status = await onLoadApiKeysStatus();
    setHasGoogleApiKeyConfigured(!!status.hasGoogleApiKey);
    setHasTogetherApiKeyConfigured(!!status.hasTogetherApiKey);
    setHasOpenAIApiKeyConfigured(!!status.hasOpenAIApiKey);
    setMaskedGoogleApiKey(status.maskedGoogleApiKey || null);
    setMaskedTogetherApiKey(status.maskedTogetherApiKey || null);
    setMaskedOpenAIApiKey(status.maskedOpenAIApiKey || null);
    setOpenAIModelInput((status.openaiModel || 'gpt-4o-mini').trim() || 'gpt-4o-mini');
  };

  const handleSaveApiKey = async () => {
    if (!keyInput.trim()) {
      setStatus({ kind: 'error', message: 'Digite uma API Key.' });
      return;
    }

    setSavingKey(true);
    setStatus(null);
    try {
      await onSaveKey(keyInput.trim());
      await refreshApiKeyStatuses();
      setStatus({ kind: 'success', message: 'API Key salva com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao salvar API Key.' });
    } finally {
      setSavingKey(false);
    }
  };

  const handleDeleteApiKey = async () => {
    setDeletingKey(true);
    setStatus(null);
    try {
      const removed = await onDeleteKey();
      if (!removed) return;
      setKeyInput('');
      setShowKey(false);
      await refreshApiKeyStatuses();
      setStatus({ kind: 'success', message: 'API Key excluída com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao excluir API Key.' });
    } finally {
      setDeletingKey(false);
    }
  };

  const handleSaveTogetherApiKey = async () => {
    if (!togetherKeyInput.trim()) {
      setStatus({ kind: 'error', message: 'Digite a Together API Key.' });
      return;
    }

    setSavingTogetherKey(true);
    setStatus(null);
    try {
      await onSaveTogetherKey(togetherKeyInput.trim());
      setShowTogetherKey(false);
      setTogetherKeyInput('');
      await refreshApiKeyStatuses();
      setStatus({ kind: 'success', message: 'Together API Key salva com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao salvar Together API Key.' });
    } finally {
      setSavingTogetherKey(false);
    }
  };

  const handleDeleteTogetherApiKey = async () => {
    setDeletingTogetherKey(true);
    setStatus(null);
    try {
      const removed = await onDeleteTogetherKey();
      if (!removed) return;
      setTogetherKeyInput('');
      setShowTogetherKey(false);
      await refreshApiKeyStatuses();
      setStatus({ kind: 'success', message: 'Together API Key excluída com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao excluir Together API Key.' });
    } finally {
      setDeletingTogetherKey(false);
    }
  };

  const handleSaveOpenAIApiKey = async () => {
    if (!openAIKeyInput.trim()) {
      setStatus({ kind: 'error', message: 'Digite a OpenAI API Key.' });
      return;
    }

    const model = (openAIModelInput || '').trim() || 'gpt-4o-mini';
    setSavingOpenAIKey(true);
    setStatus(null);
    try {
      await onSaveOpenAIKey(openAIKeyInput.trim(), model);
      setShowOpenAIKey(false);
      setOpenAIKeyInput('');
      await refreshApiKeyStatuses();
      setStatus({ kind: 'success', message: 'OpenAI API Key salva com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao salvar OpenAI API Key.' });
    } finally {
      setSavingOpenAIKey(false);
    }
  };

  const handleDeleteOpenAIApiKey = async () => {
    setDeletingOpenAIKey(true);
    setStatus(null);
    try {
      const removed = await onDeleteOpenAIKey();
      if (!removed) return;
      setOpenAIKeyInput('');
      setShowOpenAIKey(false);
      await refreshApiKeyStatuses();
      setStatus({ kind: 'success', message: 'OpenAI API Key excluída com sucesso.' });
    } catch (e: any) {
      setStatus({ kind: 'error', message: e?.message || 'Falha ao excluir OpenAI API Key.' });
    } finally {
      setDeletingOpenAIKey(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[140] bg-black/70 backdrop-blur-sm flex items-center justify-center px-4 sm:px-6 overflow-y-auto"
      style={{
        paddingTop: 'calc(env(safe-area-inset-top, 0px) + 16px)',
        paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)',
      }}
    >
      <div className="relative w-[96vw] sm:w-[95vw] max-w-[920px] max-h-[calc(100dvh-24px)] sm:max-h-[calc(100vh-32px)] rounded-xl sm:rounded-2xl border border-gray-700 bg-gray-900 shadow-2xl overflow-hidden flex flex-col">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-[10000px] top-auto h-px w-px overflow-hidden opacity-0"
        >
          <input type="text" name="username" autoComplete="username" tabIndex={-1} defaultValue="" />
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            tabIndex={-1}
            defaultValue=""
          />
        </div>
        <div className="sticky top-0 z-20 bg-gray-900 border-b border-gray-800">
          <div className="px-5 py-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-black text-white">Minha Conta</h2>
              <p className="text-sm text-gray-400 mt-1 truncate">{profile.email}</p>
            </div>
            <button
              type="button"
              className="text-gray-400 hover:text-white disabled:opacity-50 shrink-0"
              onClick={() => canClose && onClose()}
              disabled={!canClose || busy}
              title={!canClose ? 'Você precisa salvar uma chave API para continuar.' : 'Fechar'}
            >
              ✕
            </button>
          </div>

          <div className="px-5 border-t border-gray-800/80">
            <div className="flex gap-2 overflow-x-auto py-3">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-2 rounded-lg text-sm font-bold whitespace-nowrap ${
                    activeTab === tab.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 space-y-4">
          {activeTab === 'profile' && (
            <div className="space-y-4">
              <div>
                <p className="text-white font-bold">Meu Perfil</p>
                <p className="text-sm text-gray-400">
                  Gerencie suas informações de perfil da comunidade.
                </p>
              </div>

              <div className="flex items-center gap-4">
                <label className="cursor-pointer">
                  <input type="file" accept="image/*" className="hidden" onChange={handleAvatarPick} />
                  <div className="w-20 h-20 rounded-full border-2 border-indigo-500/50 overflow-hidden bg-gray-800 flex items-center justify-center">
                    {avatarUrl ? (
                      <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-10 h-10 text-gray-400" />
                    )}
                  </div>
                </label>
                <p className="text-sm text-gray-400">Clique no ícone para alterar a foto</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-bold text-gray-300">Nome *</label>
                  <input
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="Seu nome"
                    className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                  />
                </div>
                <div>
                  <label className="text-sm font-bold text-gray-300">Sobrenome *</label>
                  <input
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Seu sobrenome"
                    className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                  />
                </div>
              </div>

              <div>
                <label className="text-sm font-bold text-gray-300">Redes Sociais</label>
                <input
                  value={instagram}
                  onChange={(e) => setInstagram(e.target.value)}
                  placeholder="@seu_usuario"
                  className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                />
              </div>

              <div>
                <label className="text-sm font-bold text-gray-300">Email</label>
                <input
                  value={profile.email}
                  disabled
                  className="mt-2 w-full rounded-lg bg-gray-900 border border-gray-800 px-3 py-2 text-gray-400"
                />
                <p className="text-xs text-gray-500 mt-1">O email não pode ser alterado</p>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSaveProfile}
                  disabled={savingProfile || busy}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm disabled:opacity-50"
                >
                  {savingProfile ? 'Salvando...' : 'Salvar Alterações'}
                </button>
              </div>
            </div>
          )}

          {activeTab === 'password' && (
            <div className="space-y-4">
              <h3 className="text-white font-bold">Alterar Senha</h3>
              <div>
                <label className="text-sm font-bold text-gray-300">Senha atual</label>
                <input
                  type="password"
                  name="current_password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                />
              </div>
              <div>
                <label className="text-sm font-bold text-gray-300">Nova senha</label>
                <input
                  type="password"
                  name="new_password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                />
              </div>
              <div>
                <label className="text-sm font-bold text-gray-300">Confirmar nova senha</label>
                <input
                  type="password"
                  name="confirm_new_password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleChangePassword}
                  disabled={savingPassword || busy}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm disabled:opacity-50"
                >
                  {savingPassword ? 'Salvando...' : 'Salvar Alterações'}
                </button>
              </div>
            </div>
          )}

          {activeTab === 'apikey' && (
            <div className="space-y-4">
              <div>
                <h3 className="text-white font-bold">Minhas Chaves API</h3>
                <p className="text-sm text-gray-400">
                  Configure os provedores oficiais por conta. As chaves são criptografadas no servidor.
                </p>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-white">Links oficiais para registro de chave</p>
                  <span className="text-[11px] font-bold px-2 py-1 rounded-full border border-sky-500/40 text-sky-300 bg-sky-500/10">
                    Atualizado em 24/02/2026
                  </span>
                </div>
                <div className="space-y-2">
                  {API_KEY_REGISTRATION_LINKS.map((item) => (
                    <div
                      key={item.provider}
                      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-lg border border-gray-800 bg-gray-900/70 px-3 py-2"
                    >
                      <p className="text-sm text-gray-200 font-semibold">{item.provider}</p>
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center justify-center rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1 text-xs font-bold text-indigo-200 hover:bg-indigo-500/20"
                      >
                        {item.cta}
                      </a>
                    </div>
                  ))}
                </div>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <p className="text-sm font-bold text-white">Como cada chave e usada no app</p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-xs font-bold text-indigo-200">Google AI Studio</p>
                    <p className="text-xs text-gray-400 mt-1">
                      Gera imagens no modo padrao e nas cenas com referencia de personagem.
                    </p>
                  </div>
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-xs font-bold text-emerald-200">Together AI</p>
                    <p className="text-xs text-gray-400 mt-1">
                      Ativa o modo economico para cenas sem referencia de personagem.
                    </p>
                  </div>
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-xs font-bold text-fuchsia-200">OpenAI</p>
                    <p className="text-xs text-gray-400 mt-1">
                      Gera texto e descricoes de cena (ex.: modelo gpt-4o-mini).
                    </p>
                  </div>
                </div>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-white">
                    Custos estimados de imagem (Storyboard 1280x720)
                  </p>
                  <p className="text-[11px] text-gray-400">Valores em USD por 1.000 imagens</p>
                </div>
                <div className="overflow-x-auto rounded-lg border border-gray-800">
                  <table className="w-full min-w-[700px] text-xs">
                    <thead className="bg-gray-900/80 text-gray-300">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold">Provedor / Modelo</th>
                        <th className="px-3 py-2 text-left font-bold">Tipo</th>
                        <th className="px-3 py-2 text-left font-bold">Custo</th>
                        <th className="px-3 py-2 text-left font-bold">Recomendacao</th>
                      </tr>
                    </thead>
                    <tbody>
                      {IMAGE_COST_ESTIMATES.map((row) => (
                        <tr key={row.providerModel} className="border-t border-gray-800 text-gray-200">
                          <td className="px-3 py-2">{row.providerModel}</td>
                          <td className="px-3 py-2">{row.tier}</td>
                          <td className="px-3 py-2">{row.costPerThousand}</td>
                          <td className="px-3 py-2">{row.recommendation}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] text-gray-500">
                  Os provedores podem alterar valores sem aviso previo. Use esta tabela como referencia
                  inicial.
                </p>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-white">Custo estimado de texto (OpenAI gpt-4o-mini)</p>
                  <p className="text-[11px] text-gray-400">
                    Referencia: input US$ 0,15 / 1M e output US$ 0,60 / 1M
                  </p>
                </div>
                <p className="text-xs text-gray-400">
                  Simulacao com media de 200 tokens totais por cena (entrada + saida), cambio aproximado de
                  R$ 5,00 por US$ 1,00.
                </p>
                <div className="overflow-x-auto rounded-lg border border-gray-800">
                  <table className="w-full min-w-[560px] text-xs">
                    <thead className="bg-gray-900/80 text-gray-300">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold">Volume de cenas</th>
                        <th className="px-3 py-2 text-left font-bold">Custo (USD)</th>
                        <th className="px-3 py-2 text-left font-bold">Custo estimado (BRL)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {OPENAI_TEXT_COST_ESTIMATES.map((row) => (
                        <tr key={row.volume} className="border-t border-gray-800 text-gray-200">
                          <td className="px-3 py-2">{row.volume}</td>
                          <td className="px-3 py-2">{row.usd}</td>
                          <td className="px-3 py-2">{row.brl}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-white">Simulador rapido de custo</p>
                  <p className="text-[11px] text-gray-400">Estimativa de imagem + texto por storyboard</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-gray-300">Numero de cenas</label>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={simScenes}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setSimScenes(Number.isNaN(next) ? 0 : next);
                      }}
                      className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-300">Imagens por cena</label>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={simImagesPerScene}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setSimImagesPerScene(Number.isNaN(next) ? 0 : next);
                      }}
                      className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-300">Modelo de imagem</label>
                    <select
                      value={simImageModelId}
                      onChange={(e) =>
                        setSimImageModelId(
                          e.target.value as (typeof IMAGE_COST_CALCULATOR_OPTIONS)[number]['id']
                        )
                      }
                      className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                    >
                      {IMAGE_COST_CALCULATOR_OPTIONS.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-300">Cambio USD/BRL</label>
                    <input
                      type="number"
                      min={0}
                      step={0.01}
                      value={simUsdToBrlRate}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setSimUsdToBrlRate(Number.isNaN(next) ? 0 : next);
                      }}
                      className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-300">
                      Tokens de entrada por cena
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={simInputTokensPerScene}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setSimInputTokensPerScene(Number.isNaN(next) ? 0 : next);
                      }}
                      className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-300">
                      Tokens de saida por cena
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={simOutputTokensPerScene}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setSimOutputTokensPerScene(Number.isNaN(next) ? 0 : next);
                      }}
                      className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-indigo-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-[11px] text-gray-400">Custo de imagem</p>
                    <p className="text-sm font-bold text-indigo-200 mt-1">
                      {formatUsd(simulatorResult.imageCostUsd)}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-1">
                      {simulatorResult.totalImages.toLocaleString('pt-BR')} imagens
                    </p>
                  </div>
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-[11px] text-gray-400">Custo de texto</p>
                    <p className="text-sm font-bold text-fuchsia-200 mt-1">
                      {formatUsd(simulatorResult.textCostUsd)}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-1">
                      {(simulatorResult.totalInputTokens + simulatorResult.totalOutputTokens).toLocaleString(
                        'pt-BR'
                      )}{' '}
                      tokens
                    </p>
                  </div>
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-[11px] text-gray-400">Total em USD</p>
                    <p className="text-sm font-bold text-emerald-200 mt-1">
                      {formatUsd(simulatorResult.totalUsd)}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-1">
                      {simulatorResult.scenes.toLocaleString('pt-BR')} cenas
                    </p>
                  </div>
                  <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-3">
                    <p className="text-[11px] text-gray-400">Total em BRL (estimado)</p>
                    <p className="text-sm font-bold text-amber-200 mt-1">
                      {formatBrl(simulatorResult.totalBrl)}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-1">Cambio {simUsdToBrlRate.toFixed(2)}</p>
                  </div>
                </div>

                <p className="text-[11px] text-gray-500">
                  Esta simulacao e uma referencia operacional. Custos reais podem variar por modelo, promocao
                  e mudancas de preco dos provedores.
                </p>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-white">Google AI Studio</p>
                    <p className="text-xs text-gray-400">
                      Necessário para geração padrão de imagens e consistência com referência.
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2 py-1 rounded-full border ${
                      hasGoogleApiKeyConfigured
                        ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
                        : 'text-gray-300 border-gray-600 bg-gray-800/60'
                    }`}
                  >
                    {hasGoogleApiKeyConfigured ? 'Conectado' : 'Não configurado'}
                  </span>
                </div>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    name="google_api_key_input"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder={getProtectedKeyPlaceholder(
                      maskedGoogleApiKey,
                      showKey,
                      'Cole a Google API Key'
                    )}
                    className="w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 pr-12 text-white outline-none focus:border-indigo-600"
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center">
                    <button
                      type="button"
                      className="text-gray-400 hover:text-white"
                      onClick={() => setShowKey((value) => !value)}
                      disabled={loadingApiKeysStatus}
                    >
                      {showKey ? '🙈' : '👁️'}
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-gray-500">
                  Por segurança, a chave completa não é exibida novamente após salvar.
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleDeleteApiKey}
                    disabled={!hasGoogleApiKeyConfigured || busy}
                    className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {deletingKey ? 'Excluindo...' : 'Excluir'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveApiKey}
                    disabled={busy || !keyInput.trim()}
                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {savingKey ? 'Salvando...' : 'Salvar'}
                  </button>
                </div>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-white">Together AI</p>
                    <p className="text-xs text-gray-400">
                      Ativa o modo econômico para geração de imagens sem referência de personagem.
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2 py-1 rounded-full border ${
                      hasTogetherApiKeyConfigured
                        ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
                        : 'text-gray-300 border-gray-600 bg-gray-800/60'
                    }`}
                  >
                    {hasTogetherApiKeyConfigured ? 'Conectado' : 'Não configurado'}
                  </span>
                </div>
                <div className="relative">
                  <input
                    type={showTogetherKey ? 'text' : 'password'}
                    name="together_api_key_input"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={togetherKeyInput}
                    onChange={(e) => setTogetherKeyInput(e.target.value)}
                    placeholder={getProtectedKeyPlaceholder(
                      maskedTogetherApiKey,
                      showTogetherKey,
                      'Cole a Together API Key'
                    )}
                    className="w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 pr-12 text-white outline-none focus:border-emerald-600"
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center">
                    <button
                      type="button"
                      className="text-gray-400 hover:text-white"
                      onClick={() => setShowTogetherKey((value) => !value)}
                      disabled={loadingApiKeysStatus}
                    >
                      {showTogetherKey ? '🙈' : '👁️'}
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-gray-500">
                  Por segurança, a chave completa não é exibida novamente após salvar.
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleDeleteTogetherApiKey}
                    disabled={!hasTogetherApiKeyConfigured || busy}
                    className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {deletingTogetherKey ? 'Excluindo...' : 'Excluir'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveTogetherApiKey}
                    disabled={busy || !togetherKeyInput.trim()}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {savingTogetherKey ? 'Salvando...' : 'Salvar'}
                  </button>
                </div>
              </div>

              <div className="border border-gray-700 rounded-xl bg-gray-950/50 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-white">OpenAI</p>
                    <p className="text-xs text-gray-400">
                      Utilizado para gerar descrições visuais das cenas.
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2 py-1 rounded-full border ${
                      hasOpenAIApiKeyConfigured
                        ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
                        : 'text-gray-300 border-gray-600 bg-gray-800/60'
                    }`}
                  >
                    {hasOpenAIApiKeyConfigured ? 'Conectado' : 'Não configurado'}
                  </span>
                </div>

                <div className="relative">
                  <input
                    type={showOpenAIKey ? 'text' : 'password'}
                    name="openai_api_key_input"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={openAIKeyInput}
                    onChange={(e) => setOpenAIKeyInput(e.target.value)}
                    placeholder={getProtectedKeyPlaceholder(
                      maskedOpenAIApiKey,
                      showOpenAIKey,
                      'Cole a OpenAI API Key'
                    )}
                    className="w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 pr-12 text-white outline-none focus:border-fuchsia-600"
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center">
                    <button
                      type="button"
                      className="text-gray-400 hover:text-white"
                      onClick={() => setShowOpenAIKey((value) => !value)}
                      disabled={loadingApiKeysStatus}
                    >
                      {showOpenAIKey ? '🙈' : '👁️'}
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-gray-500">
                  Por segurança, a chave completa não é exibida novamente após salvar.
                </p>

                <div>
                  <label className="text-xs font-semibold text-gray-300">Modelo padrão</label>
                  <input
                    value={openAIModelInput}
                    onChange={(e) => setOpenAIModelInput(e.target.value)}
                    placeholder="gpt-4o-mini"
                    className="mt-2 w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 text-white outline-none focus:border-fuchsia-600"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleDeleteOpenAIApiKey}
                    disabled={!hasOpenAIApiKeyConfigured || busy}
                    className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {deletingOpenAIKey ? 'Excluindo...' : 'Excluir'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveOpenAIApiKey}
                    disabled={busy || !openAIKeyInput.trim()}
                    className="px-4 py-2 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {savingOpenAIKey ? 'Salvando...' : 'Salvar'}
                  </button>
                </div>
              </div>

              {loadingApiKeysStatus && (
                <p className="text-xs text-gray-400">Carregando status das chaves...</p>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => canClose && onClose()}
                  disabled={!canClose || busy}
                  className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white font-bold text-sm disabled:opacity-50"
                >
                  Fechar
                </button>
              </div>

              <p className="text-xs text-gray-400 border border-gray-700 rounded-lg p-3 bg-gray-950/60">
                🔒 Segurança: Suas chaves são armazenadas de forma segura e são usadas exclusivamente para
                suas gerações. Nenhum outro usuário tem acesso às suas chaves.
              </p>
            </div>
          )}

          {status && (
            <div
              className={`text-sm ${
                status.kind === 'error'
                  ? 'text-red-400'
                  : status.kind === 'success'
                  ? 'text-emerald-400'
                  : 'text-sky-400'
              }`}
            >
              {status.message}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
