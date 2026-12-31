import type { AssistantName, CodexMetrics } from './project.js';

export interface AskContext {
  view: string;
  selection: string;
  label: string;
  excerpt: string;
}

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AskReference {
  id: string;
  path: string;
  line: number;
  endLine: number | null;
  symbol: string;
}

export type AskEvent =
  { type: 'answer'; answer: string; references: AskReference[] } |
  { type: 'codexMetrics'; metrics: CodexMetrics } |
  { type: 'progress'; message: string; assistant?: AssistantName | null } |
  { type: 'error'; message: string };
