
import React, { useState, useEffect } from 'react';
import type { CharacterInput, ImageGenerationMode } from '../types';
import { ImageStyleSelector } from './ImageStyleSelector';

type SpeedOption = 'slow' | 'medium' | 'fast';
type InputFormLayoutMode = 'configurar' | 'editor';

interface InputFormProps {
    onSubmit: (
      characters: CharacterInput[], 
      script: string, 
      srtContent: string | null, 
      audioFile: File | null, 
      imageStyle: string, 
      restrictionPrompt: string,
      generationDelay: number,
      pacing: number,
      imageGenerationMode: ImageGenerationMode
    ) => void;
  isLoading: boolean;
  layoutMode?: InputFormLayoutMode;
  imageGenerationMode: ImageGenerationMode;
  onImageGenerationModeChange: (mode: ImageGenerationMode) => void;
  isEconomyModeAvailable: boolean;
  canGenerateStoryboard?: boolean;
  isCheckingApiKey?: boolean;
  generationBlockedMessage?: string;
  onOpenSettings?: () => void;
  showNoGoogleEconomyWarning?: boolean;
}

const Guidelines = () => (
  <div className="bg-gray-900/50 p-4 rounded-lg border border-gray-700 mt-6">
    <div className="flex items-center mb-3 text-yellow-400">
      <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 mr-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      </svg>
      <h3 className="text-md font-semibold">Diretrizes para Geração</h3>
    </div>
    <ul className="list-disc list-inside text-gray-400 text-xs space-y-1">
      <li>Evite nomes de celebridades ou pessoas reais.</li>
      <li>Conteúdo sensível será bloqueado pela política de segurança da Google.</li>
      <li>Texto em imagens é gerado com baixa precisão pela maioria dos modelos.</li>
    </ul>
  </div>
);

const RESTRICTION_PROMPT_EXAMPLE =
  'Foque em cenários épicos e paisagens Grandiosas. Evite Close-ups em rostos. Priorize atmosfera cinematográfica';

export function InputForm({
  onSubmit,
  isLoading,
  layoutMode = 'editor',
  imageGenerationMode,
  onImageGenerationModeChange,
  isEconomyModeAvailable,
  canGenerateStoryboard = true,
  isCheckingApiKey = false,
  generationBlockedMessage = '',
  onOpenSettings,
  showNoGoogleEconomyWarning = false,
}: InputFormProps) {
  const [useCharacters, setUseCharacters] = useState<boolean>(true);
  const [characters, setCharacters] = useState<CharacterInput[]>([
    { id: Date.now(), type: 'image', name: '', characteristic: '', context: '', file: null, previewUrl: '' }
  ]);
  const [srtFile, setSrtFile] = useState<File | null>(null);
  const [srtContent, setSrtContent] = useState<string | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [imageStyle, setImageStyle] = useState<string>('Filme Realista');
  const [restrictionPrompt, setRestrictionPrompt] = useState('');
  const [copyExampleFeedback, setCopyExampleFeedback] = useState<'idle' | 'success' | 'error'>(
    'idle'
  );
  const [validationAttempted, setValidationAttempted] = useState(false);
  
  const [generationSpeed, setGenerationSpeed] = useState<SpeedOption>('medium');
  
  // 22: Frenético, 35: Padrão, 60: Documentário
  const [pacing, setPacing] = useState<number>(35); 

  useEffect(() => {
    return () => {
      characters.forEach(char => char.previewUrl && URL.revokeObjectURL(char.previewUrl));
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    };
  }, [characters, audioPreviewUrl]);

  const addCharacter = (type: 'image' | 'ai') => {
    setCharacters(prev => [
      ...prev,
      { id: Date.now(), type, name: '', characteristic: '', context: '', file: null, previewUrl: '' }
    ]);
  };

  const removeCharacter = (id: number) => {
    setCharacters(prev => {
      const charToRemove = prev.find(c => c.id === id);
      if (charToRemove?.previewUrl) URL.revokeObjectURL(charToRemove.previewUrl);
      return prev.filter(c => c.id !== id);
    });
  };
  
  const handleCharacterChange = (id: number, field: 'name' | 'file' | 'characteristic' | 'context', value: string | File | null) => {
    setCharacters(prev => 
      prev.map(char => {
        if (char.id === id) {
          if (field === 'file') {
             if (char.previewUrl) URL.revokeObjectURL(char.previewUrl);
             const fileValue = value as File | null;
             return { ...char, file: fileValue, previewUrl: fileValue ? URL.createObjectURL(fileValue) : undefined };
          }
          if ((field === 'name' || field === 'characteristic' || field === 'context') && typeof value === 'string') {
             return { ...char, [field]: value };
          }
        }
        return char;
      })
    );
  };

  const handleSrtFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    setSrtFile(file);
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        setSrtContent(e.target?.result as string);
      };
      reader.readAsText(file);
    } else {
      setSrtContent(null);
    }
  };

  const handleAudioFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    setAudioFile(file);
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    if (file) setAudioPreviewUrl(URL.createObjectURL(file));
    else setAudioPreviewUrl(null);
  };

  const handleCopyRestrictionExample = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(RESTRICTION_PROMPT_EXAMPLE);
      } else if (typeof document !== 'undefined') {
        const fallbackInput = document.createElement('textarea');
        fallbackInput.value = RESTRICTION_PROMPT_EXAMPLE;
        fallbackInput.setAttribute('readonly', 'true');
        fallbackInput.style.position = 'fixed';
        fallbackInput.style.opacity = '0';
        document.body.appendChild(fallbackInput);
        fallbackInput.focus();
        fallbackInput.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(fallbackInput);
        if (!copied) throw new Error('Falha ao copiar');
      } else {
        throw new Error('Clipboard indisponível');
      }

      setCopyExampleFeedback('success');
    } catch {
      setCopyExampleFeedback('error');
    } finally {
      setTimeout(() => {
        setCopyExampleFeedback('idle');
      }, 1800);
    }
  };

  const isFormValid = () => {
    if (!srtFile) return false;
    if (!useCharacters) return true;
    if (characters.length === 0) return false;
    
    return characters.every(char => {
      const nameOk = char.name.trim().length > 0;
      if (char.type === 'image') return nameOk && char.file !== null;
      return nameOk;
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValidationAttempted(true);
    if (!isFormValid() || isLoading || isCheckingApiKey || !canGenerateStoryboard) return;
    
    // Mapeamento de velocidade para delay em ms
    const delayMap: Record<SpeedOption, number> = {
        fast: 2000,
        medium: 5000,
        slow: 9000
    };
    
    const delay = delayMap[generationSpeed];
    
    onSubmit(
        useCharacters ? characters : [],
        "", 
        srtContent, 
        audioFile, 
        imageStyle, 
        restrictionPrompt, 
        delay, 
        pacing,
        imageGenerationMode
    );
  };

  const showConfigureLayout = layoutMode === 'configurar';
  const isValid = isFormValid();
  const effectiveCharacters = useCharacters ? characters : [];
  const imageReferenceCount = effectiveCharacters.filter((char) => char.type === 'image').length;
  const aiDecideCount = effectiveCharacters.filter((char) => char.type === 'ai').length;
  const hasRequiredCharacterData =
    !useCharacters ||
    (characters.length > 0 &&
      characters.every((char) => {
        const nameOk = char.name.trim().length > 0;
        if (char.type === 'image') return nameOk && char.file !== null;
        return nameOk;
      }));

  const speedLabelMap: Record<SpeedOption, string> = {
    slow: 'Lento (9s/img)',
    medium: 'Médio (5s/img)',
    fast: 'Rápido (2s/img)',
  };

  const pacingLabel =
    pacing === 22 ? 'Frenético (Shorts)' : pacing === 60 ? 'Documentário' : 'Padrão (YouTube)';
  const noGoogleEconomyWarningMessage =
    'Modo Econômico ativo: sem Google, referências de personagem serão ignoradas.';
  const documentaryModeTooltip =
    'Ideal para vídeos históricos, científicos, natureza, reconstrução do passado.';
  const isGenerationBlocked = !isCheckingApiKey && !canGenerateStoryboard;
  const generationTooltip = isCheckingApiKey
    ? 'Validando chaves de API...'
    : isGenerationBlocked
    ? generationBlockedMessage || 'Configure OpenAI ou Google para texto, e Together ou Google para imagens.'
    : showNoGoogleEconomyWarning
    ? noGoogleEconomyWarningMessage
    : undefined;

  const steps = [
    {
      number: 1,
      label: 'Personagens',
      done: hasRequiredCharacterData,
    },
    {
      number: 2,
      label: 'Roteiro SRT',
      done: !!srtFile,
    },
    {
      number: 3,
      label: 'Estilo e Configuração',
      done: !!imageStyle,
    },
    {
      number: 4,
      label: 'Gerar',
      done: isValid,
    },
  ];

  return (
    <form
      onSubmit={handleSubmit}
      className={`bg-gray-800/50 p-6 rounded-lg shadow-md border border-gray-700 space-y-8 ${
        showConfigureLayout ? 'pb-28' : ''
      }`}
    >
      {showConfigureLayout && (
        <div className="space-y-4">
          <div className="bg-gray-900/70 border border-gray-700 rounded-xl p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-gray-500 font-bold mb-3">
              Etapas da Configuração
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {steps.map((step) => (
                <div
                  key={step.number}
                  className={`rounded-lg border px-3 py-2 ${
                    step.done
                      ? 'border-emerald-500/40 bg-emerald-900/20'
                      : 'border-gray-700 bg-gray-900/50'
                  }`}
                >
                  <p className="text-[10px] font-black uppercase tracking-wider text-gray-400">
                    Etapa {step.number}
                  </p>
                  <p className="text-xs font-semibold text-white mt-1">{step.label}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-gray-900/70 border border-indigo-500/20 rounded-xl p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-indigo-300 font-bold mb-3">
              Resumo da Configuração
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
                <p className="text-gray-500 uppercase text-[10px] font-bold">Personagens</p>
                <p className="text-white font-semibold mt-1">{effectiveCharacters.length}</p>
              </div>
              <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
                <p className="text-gray-500 uppercase text-[10px] font-bold">Ref. Imagem</p>
                <p className="text-white font-semibold mt-1">{imageReferenceCount}</p>
              </div>
              <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
                <p className="text-gray-500 uppercase text-[10px] font-bold">IA Decide</p>
                <p className="text-white font-semibold mt-1">{aiDecideCount}</p>
              </div>
              <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
                <p className="text-gray-500 uppercase text-[10px] font-bold">Arquivo SRT</p>
                <p className={`font-semibold mt-1 ${srtFile ? 'text-emerald-400' : 'text-yellow-400'}`}>
                  {srtFile ? 'Carregado' : 'Pendente'}
                </p>
              </div>
              <div className="bg-gray-900 border border-gray-700 rounded-lg p-3 md:col-span-2">
                <p className="text-gray-500 uppercase text-[10px] font-bold">Velocidade de Geração</p>
                <p className="text-white font-semibold mt-1">{speedLabelMap[generationSpeed]}</p>
              </div>
              <div className="bg-gray-900 border border-gray-700 rounded-lg p-3 md:col-span-2">
                <p className="text-gray-500 uppercase text-[10px] font-bold">Ritmo do Vídeo</p>
                <p className="text-white font-semibold mt-1">{pacingLabel}</p>
              </div>
            </div>
          </div>
        </div>
      )}
      
      {/* 1. CONFIGURAÇÕES GERAIS */}
      <div className="flex flex-col md:flex-row gap-6">
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-3">
            <label className="block text-lg font-bold text-gray-300 uppercase tracking-wider">
              1. Gerenciar Personagens
            </label>
            {!useCharacters && (
              <span
                title={documentaryModeTooltip}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 border border-amber-400/40 text-amber-300"
              >
                Modo Documentário
                <span className="text-amber-200" aria-hidden="true">
                  ⓘ
                </span>
              </span>
            )}
          </div>

          <div className="bg-gray-900/50 border border-gray-700 rounded-xl p-3 mb-3">
            <p className="text-[10px] font-bold uppercase text-gray-500 mb-2">Modo de personagens</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setUseCharacters(true)}
                disabled={isLoading}
                className={`rounded-lg border px-3 py-2 text-left transition-all ${
                  useCharacters
                    ? 'border-indigo-400 bg-indigo-900/35'
                    : 'border-gray-700 bg-gray-900 hover:border-gray-600'
                }`}
              >
                <p className="text-sm font-bold text-white">Usar personagens</p>
              </button>
              <button
                type="button"
                onClick={() => setUseCharacters(false)}
                disabled={isLoading}
                title={documentaryModeTooltip}
                className={`rounded-lg border px-3 py-2 text-left transition-all ${
                  !useCharacters
                    ? 'border-amber-400 bg-amber-900/20'
                    : 'border-gray-700 bg-gray-900 hover:border-gray-600'
                }`}
              >
                <p className="text-sm font-bold text-white">Criar vídeo sem personagem</p>
                <p className="text-[11px] text-gray-400 mt-1">Ideal para documentários.</p>
              </button>
            </div>
          </div>

          {useCharacters && (
            <>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => addCharacter('image')}
                  disabled={isLoading}
                  className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md font-bold text-sm transition-all"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
                  </svg>
                  + Ref. Imagem
                </button>
                <button
                  type="button"
                  onClick={() => addCharacter('ai')}
                  disabled={isLoading}
                  className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md font-bold text-sm transition-all"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
                  </svg>
                  + IA Decide
                </button>
              </div>
              {characters.length === 0 && (
                <p className="text-red-400 text-xs mt-2 font-semibold italic">Adicione pelo menos um personagem para continuar.</p>
              )}
            </>
          )}
        </div>

        <div className="flex-1">
            <label className="block text-lg font-bold text-gray-300 mb-3 uppercase tracking-wider">
            ⚙️ Velocidade na Geração
            </label>
            <div className="grid grid-cols-3 gap-2">
                <button
                    type="button"
                    onClick={() => setGenerationSpeed('slow')}
                    className={`p-3 rounded-md border transition-all flex flex-col items-center justify-center gap-1 ${generationSpeed === 'slow' ? 'bg-indigo-900/50 border-indigo-400 text-white shadow-lg' : 'bg-gray-900 border-gray-700 text-gray-500 hover:border-gray-600'}`}
                >
                    <span className="text-xs font-black uppercase">Lento</span>
                    <span className="text-[10px] opacity-70">9s/img</span>
                </button>
                <button
                    type="button"
                    onClick={() => setGenerationSpeed('medium')}
                    className={`p-3 rounded-md border transition-all flex flex-col items-center justify-center gap-1 ${generationSpeed === 'medium' ? 'bg-indigo-900/50 border-indigo-400 text-white shadow-lg' : 'bg-gray-900 border-gray-700 text-gray-500 hover:border-gray-600'}`}
                >
                    <span className="text-xs font-black uppercase">Médio</span>
                    <span className="text-[10px] opacity-70">5s/img</span>
                </button>
                <button
                    type="button"
                    onClick={() => setGenerationSpeed('fast')}
                    className={`p-3 rounded-md border transition-all flex flex-col items-center justify-center gap-1 ${generationSpeed === 'fast' ? 'bg-indigo-900/50 border-indigo-400 text-white shadow-lg' : 'bg-gray-900 border-gray-700 text-gray-500 hover:border-gray-600'}`}
                >
                    <span className="text-xs font-black uppercase">Rápido</span>
                    <span className="text-[10px] opacity-70">2s/img</span>
                </button>
            </div>
        </div>
      </div>

      {/* LISTA DINÂMICA DE PERSONAGENS */}
      {useCharacters && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
          {characters.map((char, index) => {
          const isNameInvalid = validationAttempted && !char.name.trim();
          const isFileInvalid = validationAttempted && char.type === 'image' && !char.file;
          const cardBorderColor = char.type === 'image' ? 'border-indigo-500/30' : 'border-emerald-500/30';
          const cardHeaderBg = char.type === 'image' ? 'bg-indigo-500/10' : 'bg-emerald-500/10';
          const cardTypeLabel = char.type === 'image' ? 'Referência' : 'IA Decide';

          return (
            <div key={char.id} className={`bg-gray-900/40 rounded-xl border-2 transition-all ${cardBorderColor} ${isNameInvalid || isFileInvalid ? 'border-red-500 shadow-lg shadow-red-500/20' : ''}`}>
                <div className={`flex justify-between items-center p-3 rounded-t-xl ${cardHeaderBg}`}>
                  <div className="flex items-center gap-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-gray-800 text-[10px] font-black text-gray-400">
                      {index + 1}
                    </span>
                    <span className={`text-[10px] font-black uppercase tracking-widest ${char.type === 'image' ? 'text-indigo-400' : 'text-emerald-400'}`}>
                      {cardTypeLabel}
                    </span>
                  </div>
                  <button 
                    type="button" 
                    onClick={() => removeCharacter(char.id)}
                    className="p-1 text-gray-500 hover:text-red-400 transition-colors"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                      <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>

                <div className="p-4 space-y-4">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-gray-500 uppercase ml-1">Nome do Personagem *</label>
                    <input
                        type="text"
                        placeholder="Ex: Dr. Smith"
                        value={char.name}
                        onChange={(e) => handleCharacterChange(char.id, 'name', e.target.value)}
                        disabled={isLoading}
                        className={`w-full p-2.5 bg-gray-800 border rounded-lg text-sm transition-all focus:ring-2 focus:ring-indigo-500 ${isNameInvalid ? 'border-red-500' : 'border-gray-700'}`}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-gray-500 uppercase ml-1">Traits Visuais</label>
                      <textarea
                          placeholder="Ex: Cabelos brancos, olhos profundos..."
                          value={char.characteristic || ''}
                          onChange={(e) => handleCharacterChange(char.id, 'characteristic', e.target.value)}
                          disabled={isLoading}
                          rows={2}
                          className="w-full p-2.5 bg-gray-800 border border-gray-700 rounded-lg text-xs resize-none focus:ring-1 focus:ring-indigo-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-indigo-400/80 uppercase ml-1">Contexto no Roteiro</label>
                      <textarea
                          placeholder="Ex: Ele é o mentor sábio que guia o herói."
                          value={char.context || ''}
                          onChange={(e) => handleCharacterChange(char.id, 'context', e.target.value)}
                          disabled={isLoading}
                          rows={2}
                          className="w-full p-2.5 bg-gray-900 border border-indigo-900/30 rounded-lg text-xs resize-none text-indigo-100 placeholder:text-gray-700 focus:ring-1 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  {char.type === 'image' && (
                    <div className="space-y-2 pt-2 border-t border-gray-800">
                        <label className={`block w-full text-xs cursor-pointer group ${isFileInvalid ? 'ring-2 ring-red-500 rounded-lg' : ''}`}>
                            <div className="flex flex-col items-center justify-center p-4 border-2 border-dashed border-gray-700 rounded-xl group-hover:bg-gray-800/50 group-hover:border-indigo-500/50 transition-all">
                                {char.previewUrl ? (
                                  <img src={char.previewUrl} className="w-16 h-16 object-cover rounded-full border-2 border-indigo-500 mb-2 shadow-lg" />
                                ) : (
                                  <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-gray-600 mb-1 group-hover:text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                                  </svg>
                                )}
                                <span className="text-[10px] font-black uppercase text-gray-500 group-hover:text-indigo-300">
                                  {char.file ? char.file.name : 'Subir Imagem *'}
                                </span>
                            </div>
                             <input
                                type="file"
                                accept="image/*"
                                onChange={(e) => handleCharacterChange(char.id, 'file', e.target.files ? e.target.files[0] : null)}
                                disabled={isLoading}
                                className="hidden"
                            />
                        </label>
                    </div>
                  )}
                </div>
            </div>
            );
          })}
        </div>
      )}

      <div className="space-y-6">
        <div>
          <label className="block text-lg font-bold text-gray-300 mb-3 uppercase tracking-wider">2. Roteiro (.srt)</label>
          <div className={`bg-gray-900/50 p-5 rounded-xl border-2 transition-all ${validationAttempted && !srtFile ? 'border-red-500' : 'border-gray-700'}`}>
              
              <div className="mb-6">
                  <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 mb-2 block">Ritmo do Vídeo (Cortes e Duração)</label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { value: 22, label: 'Frenético (Shorts)', desc: '~20 palavras/cena' },
                      { value: 35, label: 'Padrão (YouTube)', desc: '~35 palavras/cena' },
                      { value: 60, label: 'Documentário', desc: '~60 palavras/cena' }
                    ].map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setPacing(opt.value)}
                        className={`p-3 rounded-lg border text-left transition-all ${pacing === opt.value ? 'bg-indigo-900/60 border-indigo-400 ring-1 ring-indigo-400' : 'bg-gray-800 border-gray-700 hover:border-gray-600'}`}
                      >
                        <div className={`text-xs font-black uppercase ${pacing === opt.value ? 'text-white' : 'text-gray-400'}`}>{opt.label}</div>
                        <div className="text-[10px] text-gray-500 mt-1">{opt.desc}</div>
                      </button>
                    ))}
                  </div>
              </div>
              
              <div className="flex flex-col md:flex-row gap-4">
                  <div className="flex-1 space-y-2">
                    <label className="text-[10px] font-bold text-indigo-300 uppercase ml-1">Upload Arquivo de Legenda (.srt) *OBRIGATÓRIO</label>
                    <input
                        type="file"
                        accept=".srt"
                        onChange={handleSrtFileChange}
                        disabled={isLoading}
                        className="w-full text-xs text-gray-400 file:bg-indigo-700 file:text-white file:border-0 file:rounded-md file:px-4 file:py-3 file:mr-4 file:font-semibold file:hover:bg-indigo-600 transition-all cursor-pointer bg-gray-800/50 rounded-lg border border-gray-600 p-1"
                    />
                    <p className="text-[10px] text-gray-500 ml-1">Este arquivo definirá as cenas e o texto.</p>
                  </div>
                  <div className="flex-1 space-y-2">
                    <label className="text-[10px] font-bold text-emerald-300 uppercase ml-1">Áudio da Narração (Opcional)</label>
                    <input
                        type="file"
                        accept="audio/*"
                        onChange={handleAudioFileChange}
                        disabled={isLoading}
                        className="w-full text-xs text-gray-400 file:bg-emerald-700 file:text-white file:border-0 file:rounded-md file:px-4 file:py-3 file:mr-4 file:font-semibold file:hover:bg-emerald-600 transition-all cursor-pointer bg-gray-800/50 rounded-lg border border-gray-600 p-1"
                    />
                    {audioPreviewUrl && <audio controls src={audioPreviewUrl} className="w-full h-8 mt-1" />}
                    <p className="text-[10px] text-gray-500 ml-1">Sincroniza a duração exata do vídeo.</p>
                  </div>
              </div>
          </div>
        </div>

        <div>
          <label className="block text-lg font-bold text-gray-300 mb-3 uppercase tracking-wider">3. Estilo Visual</label>
          <ImageStyleSelector selectedStyle={imageStyle} onStyleChange={setImageStyle} isDisabled={isLoading} />
        </div>

        <div>
          <label className="block text-lg font-bold text-gray-300 mb-3 uppercase tracking-wider">
            4. Modo de Geração de Imagem
          </label>
          <div className="bg-gray-900/50 border border-gray-700 rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onImageGenerationModeChange('standard')}
                disabled={isLoading}
                className={`rounded-lg border px-3 py-3 text-left transition-all ${
                  imageGenerationMode === 'standard'
                    ? 'border-indigo-400 bg-indigo-900/40'
                    : 'border-gray-700 bg-gray-900 hover:border-gray-600'
                }`}
              >
                <p className="text-sm font-bold text-white">Padrão (Google)</p>
                <p className="text-xs text-gray-400 mt-1">
                  Usa Imagen 4 por padrão e Gemini Flash Image quando houver referência.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!isEconomyModeAvailable) return;
                  onImageGenerationModeChange('economy_realistic');
                }}
                disabled={isLoading || !isEconomyModeAvailable}
                className={`rounded-lg border px-3 py-3 text-left transition-all ${
                  imageGenerationMode === 'economy_realistic'
                    ? 'border-emerald-400 bg-emerald-900/30'
                    : 'border-gray-700 bg-gray-900 hover:border-gray-600'
                } ${!isEconomyModeAvailable ? 'opacity-55 cursor-not-allowed' : ''}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-bold text-white">Modo Realista (Rápido) (Together)</p>
                  <span className="text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full border border-emerald-500/40 text-emerald-300 bg-emerald-900/30">
                    Econômico
                  </span>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  Para cenas sem referência de personagem, usa Rundiffusion/Juggernaut-Lightning-Flux com fallback para Imagen 4.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!isEconomyModeAvailable) return;
                  onImageGenerationModeChange('economy');
                }}
                disabled={isLoading || !isEconomyModeAvailable}
                className={`rounded-lg border px-3 py-3 text-left transition-all ${
                  imageGenerationMode === 'economy'
                    ? 'border-cyan-400 bg-cyan-900/30'
                    : 'border-gray-700 bg-gray-900 hover:border-gray-600'
                } ${!isEconomyModeAvailable ? 'opacity-55 cursor-not-allowed' : ''}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-bold text-white">Modo Ultra Detalhado (Together)</p>
                  <span className="text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full border border-cyan-500/40 text-cyan-300 bg-cyan-900/30">
                    Econômico
                  </span>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  Para cenas sem referência de personagem, usa FLUX.1-schnell com fallback para Imagen 4.
                </p>
              </button>
            </div>

            {!isEconomyModeAvailable && (
              <p className="text-[11px] text-amber-300">
                Configure a Together API Key em Minha Conta para habilitar os modos econômicos.
              </p>
            )}
          </div>
        </div>

        <div>
          <label className="block text-lg font-bold text-gray-300 mb-3 uppercase tracking-wider">
            🛑 Restrições Globais (Prompt Negativo)
          </label>
          <textarea
              placeholder="Ex: Nunca gere personagens com 3 braços. Mantenha o cenário sempre escuro..."
              value={restrictionPrompt}
              onChange={(e) => setRestrictionPrompt(e.target.value)}
              disabled={isLoading}
              rows={3}
              className="w-full p-4 bg-gray-900 border border-gray-700 rounded-xl text-xs text-gray-400 resize-none focus:ring-1 focus:ring-red-500/50"
          />
          <div className="mt-2 rounded-lg border border-gray-700 bg-gray-900/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400">Exemplo</p>
              <button
                type="button"
                onClick={handleCopyRestrictionExample}
                className="px-2.5 py-1 rounded-md border border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20 text-[11px] font-bold"
              >
                Copiar exemplo
              </button>
            </div>
            <p className="mt-1 text-xs text-gray-300 leading-relaxed">{RESTRICTION_PROMPT_EXAMPLE}</p>
            {copyExampleFeedback === 'success' && (
              <p className="mt-2 text-[11px] font-semibold text-emerald-300">Exemplo copiado.</p>
            )}
            {copyExampleFeedback === 'error' && (
              <p className="mt-2 text-[11px] font-semibold text-red-300">
                Não foi possível copiar automaticamente.
              </p>
            )}
          </div>
        </div>
      </div>

      {!showConfigureLayout && (
        <div className="text-center pt-10 border-t border-gray-700">
          <button
            type="submit"
            disabled={isLoading || !isValid || isCheckingApiKey || !canGenerateStoryboard}
            title={generationTooltip}
            className={`px-16 py-5 rounded-2xl font-black text-2xl tracking-widest transition-all ${
              isLoading || isCheckingApiKey || !canGenerateStoryboard
                ? 'bg-gray-700 cursor-not-allowed scale-95'
                : 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 hover:scale-105 active:scale-95 shadow-2xl shadow-indigo-500/40'
            }`}
          >
            {isLoading ? '⚙️ PROCESSANDO...' : '🚀 CRIAR STORYBOARD'}
          </button>
          {isGenerationBlocked && (
            <div className="mt-4 space-y-2">
              <p className="text-amber-300 text-xs font-semibold">
                {generationBlockedMessage ||
                  'Configure OpenAI ou Google para texto, e Together ou Google para imagens.'}
              </p>
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className="px-4 py-2 text-xs font-black rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-900"
              >
                Configurar Chaves API
              </button>
            </div>
          )}
          {showNoGoogleEconomyWarning && (
            <p className="text-blue-300 text-xs mt-4 font-semibold">{noGoogleEconomyWarningMessage}</p>
          )}
          {validationAttempted && !isValid && (
            <p className="text-red-400 text-xs mt-4 font-bold animate-pulse">
              {!srtFile
                ? '⚠️ O arquivo .SRT é obrigatório.'
                : 'Preencha todos os campos obrigatórios (*) antes de iniciar.'}
            </p>
          )}
        </div>
      )}

      {showConfigureLayout && (
        <div className="fixed bottom-0 left-0 right-0 z-40 px-4 pb-4">
          <div className="max-w-6xl mx-auto rounded-2xl border border-indigo-500/30 bg-gray-950/95 backdrop-blur p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 shadow-2xl">
            <div>
              <p className="text-[11px] uppercase tracking-widest text-indigo-300 font-bold">
                Etapa Final
              </p>
              <p className="text-xs text-gray-300">
                Revise o resumo e clique para gerar seu storyboard.
              </p>
              {validationAttempted && !isValid && (
                <p className="text-red-400 text-[11px] mt-1 font-semibold">
                  {!srtFile
                    ? '⚠️ O arquivo .SRT é obrigatório.'
                    : 'Preencha todos os campos obrigatórios (*) antes de iniciar.'}
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={isLoading || !isValid || isCheckingApiKey || !canGenerateStoryboard}
              title={generationTooltip}
              className={`px-8 py-3 rounded-xl font-black text-sm uppercase tracking-wider transition-all ${
                isLoading || !isValid || isCheckingApiKey || !canGenerateStoryboard
                  ? 'bg-gray-700 text-gray-300 cursor-not-allowed'
                  : 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white hover:from-indigo-500 hover:to-purple-500'
              }`}
            >
              {isLoading ? 'Processando...' : 'Gerar Storyboard'}
            </button>
            {isGenerationBlocked && (
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className="px-4 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-900 text-xs font-black uppercase tracking-wider"
              >
                Configurar Chaves API
              </button>
            )}
          </div>
          {isGenerationBlocked && (
            <p className="text-amber-300 text-[11px] mt-1">
              {generationBlockedMessage ||
                'Configure OpenAI ou Google para texto, e Together ou Google para imagens.'}
            </p>
          )}
          {showNoGoogleEconomyWarning && (
            <p className="text-blue-300 text-[11px] mt-1">{noGoogleEconomyWarningMessage}</p>
          )}
        </div>
      )}
      
      <Guidelines />
    </form>
  );
}
