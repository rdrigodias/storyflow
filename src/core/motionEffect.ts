export const SCENE_MOTION_EFFECT_VALUES = [
  'none',
  'zoom_in',
  'ken_burns_classic',
  'organic',
  'organic_v2',
] as const;

export type SceneMotionEffect = (typeof SCENE_MOTION_EFFECT_VALUES)[number];

export const DEFAULT_SCENE_MOTION_EFFECT: SceneMotionEffect = 'none';

const SCENE_MOTION_EFFECT_SET = new Set<string>(SCENE_MOTION_EFFECT_VALUES);

export const SCENE_MOTION_EFFECT_LABEL: Record<SceneMotionEffect, string> = {
  none: 'Sem efeito',
  zoom_in: 'Zoom In',
  ken_burns_classic: 'Ken Burns clássico',
  organic: 'Organic Motion',
  organic_v2: 'Organic Motion 2.0',
};

export function isSceneMotionEffect(value: unknown): value is SceneMotionEffect {
  return typeof value === 'string' && SCENE_MOTION_EFFECT_SET.has(value);
}

export function normalizeSceneMotionEffect(
  value: unknown,
  fallback: SceneMotionEffect = DEFAULT_SCENE_MOTION_EFFECT
): SceneMotionEffect {
  if (isSceneMotionEffect(value)) return value;
  return fallback;
}
