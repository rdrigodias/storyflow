export const SCENE_MOTION_EFFECT_VALUES = [
  'none',
  'zoom_in',
  'ken_burns_classic',
  'organic',
  'organic_v2',
] as const;

export type SceneMotionEffect = (typeof SCENE_MOTION_EFFECT_VALUES)[number];

const MOTION_EFFECT_SET = new Set<string>(SCENE_MOTION_EFFECT_VALUES);
const FALLBACK_MOTION_EFFECT: SceneMotionEffect = 'none';

export const DEFAULT_MOTION_EFFECT = normalizeSceneMotionEffect(
  process.env.MOTION_EFFECT_DEFAULT,
  FALLBACK_MOTION_EFFECT
);

export function isSceneMotionEffect(value: unknown): value is SceneMotionEffect {
  return typeof value === 'string' && MOTION_EFFECT_SET.has(value);
}

export function normalizeSceneMotionEffect(
  value: unknown,
  fallback: SceneMotionEffect = DEFAULT_MOTION_EFFECT
): SceneMotionEffect {
  if (isSceneMotionEffect(value)) return value;
  return fallback;
}
