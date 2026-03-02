import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  base: {
    service: 'storyflow-backend',
  },
  redact: {
    paths: [
      'req.headers.authorization',
      'authorization',
      'apiKey',
      'googleApiKey',
      'togetherApiKey',
      'openaiApiKey',
      'openAIApiKey',
    ],
    censor: '[REDACTED]',
  },
});
