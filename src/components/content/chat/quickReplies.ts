import type { AsyncQuestion, RequestQuestion } from '../../../api/requestUserInput'

/** A tappable answer: what it says, what it sends, and the option's description if any. */
export type QuickReplyOption = { label: string; value: string; detail: string }

export type QuickReplyQuestion = { questionId: string; text: string; options: QuickReplyOption[]; allowOther: boolean }

const MAX_OPTIONS = 4
const MAX_LABEL_CHARS = 32
const MAX_DETAIL_CHARS = 60
const RECOMMENDED = /\s*\(recommended\)$/iu

function isShort(label: string, detail: string): boolean {
  return label.length > 0 && label.length <= MAX_LABEL_CHARS && detail.length <= MAX_DETAIL_CHARS
}

/**
 * Chips for a waiting question when it is a single question with a few short
 * options, no multiple choice, no secret and no previews; null keeps the full card.
 */
export function quickRepliesForRequest(questions: RequestQuestion[]): QuickReplyQuestion | null {
  if (questions.length !== 1) return null
  const [question] = questions
  if (!question || question.multiSelect || question.isSecret) return null
  const { options } = question
  if (options.length === 0 || options.length > MAX_OPTIONS) return null
  if (options.some((option) => option.preview.trim() || !isShort(option.label.replace(RECOMMENDED, '').trim(), option.description.trim()))) return null
  const text = question.question.trim() || question.header.trim()
  if (!text) return null
  return {
    questionId: question.id,
    text,
    options: options.map((option) => ({ label: option.label.replace(RECOMMENDED, '').trim(), value: option.label, detail: option.description.trim() })),
    allowOther: question.isOther,
  }
}

/** Chips for a Codex async question, under the same rules; such questions always take a written answer too. */
export function quickRepliesForAsync(questions: AsyncQuestion[]): QuickReplyQuestion | null {
  if (questions.length !== 1) return null
  const [question] = questions
  if (!question || question.options.length === 0 || question.options.length > MAX_OPTIONS) return null
  if (question.options.some((option) => !isShort(option.trim(), ''))) return null
  return {
    questionId: question.id,
    text: question.title.trim(),
    options: question.options.map((option) => ({ label: option.trim(), value: option, detail: '' })),
    allowOther: true,
  }
}
