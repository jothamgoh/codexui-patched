<template>
  <form class="thread-composer" ref="composerRootRef" :class="{ 'is-duet': isPhone, 'is-card': !isPhone }" @submit.prevent>
    <ComposerSettingsChips
      v-if="isPhone && settingsLayout.chips && (modelChoiceOptions.length > 0 || effortChoiceOptions.length > 0 || contextUsageChip || costText)"
      :model-options="modelChoiceOptions"
      :selected-model="selectedModel"
      :selected-model-label="selectedModelLabel"
      :model-disabled="modelPickerDisabled"
      :effort-options="effortChoiceOptions"
      :selected-effort="selectedReasoningEffort"
      :effort-title="reasoningPlaceholder"
      :effort-disabled="effortPickerDisabled"
      :context="contextUsageChip"
      :cost="costText"
      @update:model="onModelSelect"
      @update:effort="onReasoningEffortSelect"
    />
    <div
      class="thread-composer-shell"
      :class="{ 'is-duet': isPhone, 'is-pill': usesPill && !isStacked, 'is-stacked': isStacked, 'is-card': !isPhone, 'is-calm-desk': isCalmDesk }"
    >
      <div v-if="responseTextAnnotations.length > 0" class="thread-composer-response-annotations">
        <Popover @update:open="(open: boolean) => { if (!open) cancelAnnotationEdit() }">
          <PopoverTrigger as-child>
            <button class="thread-composer-response-annotations-trigger" type="button">
              <MessageSquareQuote class="thread-composer-response-annotations-trigger-icon" />
              <span>{{ selectionCountLabel(responseTextAnnotations.length) }}</span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            class="thread-composer-response-annotations-popover"
            align="start"
            side="top"
            :side-offset="8"
          >
            <div class="thread-composer-response-annotations-header">
              <span>Added from replies</span>
              <span>{{ responseTextAnnotations.length }}</span>
            </div>
            <div class="thread-composer-response-annotations-list">
              <blockquote
                v-for="annotation in responseTextAnnotations"
                :key="annotation.id"
                class="thread-composer-response-annotation"
              >
                <div class="thread-composer-response-annotation-content">
                  <p class="thread-composer-response-annotation-quote">{{ annotation.text }}</p>
                  <form
                    v-if="editingAnnotationId === annotation.id"
                    class="thread-composer-response-annotation-editor"
                    @submit.prevent="saveAnnotationEdit(annotation.id)"
                  >
                    <DictationField
                      v-model="annotationEditText"
                      multiline
                      label="Comment"
                      placeholder="Add an optional comment…"
                      :rows="2"
                      @busy-change="annotationEditBusy = $event"
                    />
                    <div class="thread-composer-response-annotation-editor-actions">
                      <Button type="button" variant="ghost" size="sm" @click="cancelAnnotationEdit">Cancel</Button>
                      <Button type="submit" size="sm" :disabled="annotationEditBusy">Save</Button>
                    </div>
                  </form>
                  <template v-else>
                    <p v-if="annotation.annotation" class="thread-composer-response-annotation-comment">
                      {{ annotation.annotation }}
                    </p>
                    <button type="button" class="thread-composer-response-annotation-edit" @click="startAnnotationEdit(annotation)">
                      {{ annotation.annotation ? 'Edit comment' : 'Add a comment' }}
                    </button>
                  </template>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="thread-composer-response-annotation-remove"
                  :aria-label="`Remove selection: ${annotation.text.slice(0, 40)}`"
                  @click="removeResponseAnnotation(annotation.id)"
                >
                  <X />
                </Button>
              </blockquote>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <div v-if="selectedImages.length > 0" class="thread-composer-attachments">
        <div v-for="image in selectedImages" :key="image.id" class="thread-composer-attachment">
          <img class="thread-composer-attachment-image" :src="image.url" :alt="image.name || 'Selected image'" />
          <button
            class="thread-composer-attachment-remove"
            type="button"
            :aria-label="`Remove ${image.name || 'image'}`"
            :disabled="isInteractionDisabled"
            @click="removeImage(image.id)"
          >
            x
          </button>
        </div>
      </div>

      <div v-if="detachedFileAttachments.length > 0" class="thread-composer-file-chips">
        <span v-for="att in detachedFileAttachments" :key="att.fsPath" class="thread-composer-file-chip">
          <IconTablerFilePencil class="thread-composer-file-chip-icon" />
          <span class="thread-composer-file-chip-name" :title="att.fsPath">{{ att.label }}</span>
          <button
            class="thread-composer-file-chip-remove"
            type="button"
            :aria-label="`Remove ${att.label}`"
            :disabled="isInteractionDisabled"
            @click="removeFileAttachment(att.fsPath)"
          >×</button>
        </span>
      </div>

      <div v-if="selectedSkills.length > 0" class="thread-composer-skill-chips">
        <span v-for="skill in selectedSkills" :key="skill.path" class="thread-composer-skill-chip">
          <span class="thread-composer-skill-chip-name">{{ skill.name }}</span>
          <button
            class="thread-composer-skill-chip-remove"
            type="button"
            :aria-label="`Remove skill ${skill.name}`"
            @click="removeSkill(skill.path)"
          >×</button>
        </span>
      </div>

      <div v-if="selectedPlugins.length > 0" class="thread-composer-plugin-chips">
        <span v-for="plugin in selectedPlugins" :key="plugin.id" class="thread-composer-plugin-chip">
          <Blocks class="thread-composer-plugin-chip-icon" aria-hidden="true" />
          <span class="thread-composer-plugin-chip-name">{{ plugin.displayName }}</span>
          <button
            class="thread-composer-plugin-chip-remove"
            type="button"
            :aria-label="`Remove plugin ${plugin.displayName}`"
            @click="removePlugin(plugin.id)"
          >×</button>
        </span>
      </div>

      <div v-if="selectedThreads.length > 0" class="thread-composer-thread-chips">
        <span v-for="thread in selectedThreads" :key="thread.id" class="thread-composer-thread-chip">
          <MessageSquare class="thread-composer-thread-chip-icon" aria-hidden="true" />
          <span class="thread-composer-thread-chip-name">{{ thread.name }}</span>
          <button
            class="thread-composer-thread-chip-remove"
            type="button"
            :aria-label="`Remove chat ${thread.name}`"
            @click="removeThreadMention(thread.id)"
          >×</button>
        </span>
      </div>

      <div v-if="goal || isGoalEditorOpen" class="thread-composer-goal-card">
        <div class="thread-composer-goal-header">
          <div class="thread-composer-goal-summary">
            <span class="thread-composer-goal-badge">Goal</span>
            <span v-if="goalStatusSummary" class="thread-composer-goal-status">{{ goalStatusSummary }}</span>
            <span v-if="goalProgressSummary" class="thread-composer-goal-progress">{{ goalProgressSummary }}</span>
          </div>
          <div class="thread-composer-goal-actions">
            <button
              v-if="goal && goal.status === 'active'"
              class="thread-composer-goal-action"
              type="button"
              :disabled="isInteractionDisabled"
              @click="emitGoalStatusUpdate('paused')"
            >
              Pause
            </button>
            <button
              v-else-if="goal"
              class="thread-composer-goal-action"
              type="button"
              :disabled="isInteractionDisabled"
              @click="emitGoalStatusUpdate('active')"
            >
              Resume
            </button>
            <button
              v-if="goal"
              class="thread-composer-goal-action"
              type="button"
              :disabled="isInteractionDisabled"
              @click="openGoalEditor(goal.objective)"
            >
              Edit
            </button>
            <button
              v-if="goal"
              class="thread-composer-goal-action thread-composer-goal-action--danger"
              type="button"
              :disabled="isInteractionDisabled"
              @click="emit('clear-goal')"
            >
              Clear
            </button>
          </div>
        </div>

        <template v-if="isGoalEditorOpen">
          <div class="thread-composer-goal-input">
            <DictationField
              ref="goalInputRef"
              v-model="goalDraft"
              multiline
              label="Goal"
              rows="3"
              placeholder="Set a goal this chat should keep working on…"
              :disabled="isInteractionDisabled"
              @keydown="onGoalInputKeydown"
              @busy-change="goalDictating = $event"
            />
          </div>
          <div class="thread-composer-goal-editor-actions">
            <button
              class="thread-composer-goal-save"
              type="button"
              :disabled="isInteractionDisabled || goalDictating || goalDraft.trim().length === 0"
              @click="saveGoal"
            >
              Save
            </button>
            <button
              class="thread-composer-goal-cancel"
              type="button"
              :disabled="isInteractionDisabled"
              @click="closeGoalEditor"
            >
              Cancel
            </button>
          </div>
        </template>

        <template v-else-if="goal">
          <p class="thread-composer-goal-objective" :class="{ 'is-collapsed': !isGoalObjectiveExpanded }">
            {{ goal.objective }}
          </p>
          <button
            v-if="shouldShowGoalExpand"
            class="thread-composer-goal-expand"
            type="button"
            @click="isGoalObjectiveExpanded = !isGoalObjectiveExpanded"
          >
            {{ isGoalObjectiveExpanded ? 'Hide full goal' : 'Show full goal' }}
          </button>
        </template>
      </div>

      <div class="thread-composer-input-wrap">
        <div
          v-if="isFileMentionOpen"
          class="thread-composer-file-mentions"
          role="listbox"
          aria-label="Composer mentions"
        >
          <template v-if="composerMentionSuggestions.length > 0">
            <template v-if="pluginMentionSuggestions.length > 0">
              <div class="thread-composer-file-mention-section">Plugins</div>
              <button
                v-for="(plugin, index) in pluginMentionSuggestions"
                :key="plugin.path"
                class="thread-composer-file-mention-row"
                :class="{ 'is-active': index === fileMentionHighlightedIndex }"
                type="button"
                role="option"
                :aria-selected="index === fileMentionHighlightedIndex"
                @mousedown.prevent="applyPluginMention(plugin)"
              >
                <Blocks class="thread-composer-file-mention-plugin-icon" aria-hidden="true" />
                <span class="thread-composer-file-mention-text">
                  <span class="thread-composer-file-mention-name">{{ plugin.displayName }}</span>
                  <span v-if="plugin.description" class="thread-composer-file-mention-dir">
                    {{ plugin.description }}
                  </span>
                </span>
                <Check
                  v-if="selectedPluginIds.has(plugin.id)"
                  class="thread-composer-file-mention-check"
                  aria-hidden="true"
                />
              </button>
            </template>
            <template v-if="threadMentionSuggestions.length > 0">
              <div class="thread-composer-file-mention-section">Chats</div>
              <button
                v-for="(thread, index) in threadMentionSuggestions"
                :key="thread.path"
                class="thread-composer-file-mention-row"
                :class="{ 'is-active': pluginMentionSuggestions.length + index === fileMentionHighlightedIndex }"
                type="button"
                role="option"
                :aria-selected="pluginMentionSuggestions.length + index === fileMentionHighlightedIndex"
                @mousedown.prevent="applyThreadMention(thread)"
              >
                <MessageSquare class="thread-composer-file-mention-plugin-icon" aria-hidden="true" />
                <span class="thread-composer-file-mention-text">
                  <span class="thread-composer-file-mention-name">{{ thread.name }}</span>
                </span>
                <Check
                  v-if="selectedThreadMentionIds.has(thread.id)"
                  class="thread-composer-file-mention-check"
                  aria-hidden="true"
                />
              </button>
            </template>
            <div v-if="fileMentionSuggestions.length > 0" class="thread-composer-file-mention-section">
              Files
            </div>
            <button
              v-for="(item, index) in fileMentionSuggestions"
              :key="item.path"
              class="thread-composer-file-mention-row"
              :class="{ 'is-active': pluginMentionSuggestions.length + threadMentionSuggestions.length + index === fileMentionHighlightedIndex }"
              type="button"
              role="option"
              :aria-selected="pluginMentionSuggestions.length + threadMentionSuggestions.length + index === fileMentionHighlightedIndex"
              @mousedown.prevent="applyFileMention(item)"
            >
              <span
                v-if="getMentionBadgeText(item.path)"
                class="thread-composer-file-mention-icon-badge"
                :class="`is-${getMentionBadgeClass(item.path)}`"
              >
                {{ getMentionBadgeText(item.path) }}
              </span>
              <span v-else-if="isMarkdownFile(item.path)" class="thread-composer-file-mention-icon-markdown">↓</span>
              <IconTablerFilePencil v-else class="thread-composer-file-mention-icon-file" />
              <span class="thread-composer-file-mention-text">
                <span class="thread-composer-file-mention-name">{{ getMentionFileName(item.path) }}</span>
                <span v-if="getMentionDirName(item.path)" class="thread-composer-file-mention-dir">{{ getMentionDirName(item.path) }}</span>
              </span>
            </button>
          </template>
          <div v-else class="thread-composer-file-mention-empty">No matching plugins, chats, or files</div>
        </div>
        <textarea
          ref="inputRef"
          :value="draft"
          class="thread-composer-input"
          rows="1"
          :placeholder="placeholderText"
          :disabled="isInteractionDisabled"
          @input="onInputChange"
          @keydown="onInputKeydown"
          @paste="onInputPaste"
        />
        <ComposerSkillPicker
          :skills="skillOptions"
          :visible="isSlashMenuOpen"
          :anchor-bottom="isPhone ? undefined : 44"
          :anchor-left="0"
          :filter="draft.startsWith('/') ? draft.slice(1) : ''"
          @select="onSlashSkillSelect"
          @close="closeSlashMenu"
        />
      </div>

      <p v-if="dictationStatus" :class="dictationError ? 'thread-composer-dictation-status' : 'sr-only'" :role="dictationError ? 'alert' : 'status'" data-dictation-status>
        {{ dictationStatus }}
        <button v-if="canRetryDictation" type="button" class="underline" @click="retryTranscription">Retry transcription</button>
      </p>
      <div class="thread-composer-controls">
        <div class="thread-composer-option-strip">
          <div ref="attachMenuRootRef" class="thread-composer-attach">
            <button
              class="thread-composer-attach-trigger"
              type="button"
              :aria-label="isPhone ? 'Add to chat' : 'Add photos & files'"
              :title="isPhone ? undefined : 'Add photos & files'"
              :disabled="isInteractionDisabled"
              @click="toggleAttachMenu"
            >
              <Plus class="thread-composer-attach-icon" aria-hidden="true" />
            </button>

            <div
              v-if="isAttachMenuOpen && !isPhone"
              class="thread-composer-attach-menu"
            >
              <button
                class="thread-composer-attach-item"
                type="button"
                :disabled="isInteractionDisabled"
                @click="triggerPhotoLibrary"
              >
                Add photos & files
              </button>
              <button
                class="thread-composer-attach-item"
                type="button"
                :disabled="isInteractionDisabled"
                @click="triggerCameraCapture"
              >
                Take photo
              </button>
              <!-- A calm chat keeps its skills here, as the phone's "+" sheet does, instead of a chip. -->
              <button
                v-if="isCalmDesk && (skills ?? []).length > 0"
                class="thread-composer-attach-item thread-composer-attach-item--skills"
                type="button"
                :disabled="disabled || !activeThreadId || isTurnInProgress"
                @click="isAttachMenuOpen = false; openSkillsSheet()"
              >
                <span>Skills</span>
                <span v-if="selectedSkills.length > 0" class="thread-composer-attach-item-detail">{{ selectedSkills.length }} on</span>
              </button>
              <div v-if="settingsEntry" class="thread-composer-attach-settings">
                <button
                  class="thread-composer-attach-item thread-composer-attach-item--settings"
                  type="button"
                  :disabled="settingsEntry.disabled"
                  :aria-label="`Model and effort: ${settingsEntry.summary}`"
                  @click="openModelSheet"
                >
                  <span>Model and effort</span>
                  <span class="thread-composer-attach-item-detail">{{ settingsEntry.summary }}</span>
                </button>
                <p v-if="settingsEntry.note" class="thread-composer-attach-note" :class="`is-${settingsEntry.tone}`">
                  {{ settingsEntry.note }}
                </p>
              </div>
            </div>
          </div>

          <ComposerDropdown
            v-if="!isPhone && settingsLayout.chips"
            class="thread-composer-control thread-composer-control--model"
            :model-value="selectedModel"
            :options="modelChoiceOptions"
            :trigger-label="selectedModelChipLabel"
            placeholder="Model"
            open-direction="up"
            :disabled="modelPickerDisabled"
            @update:model-value="onModelSelect"
          />

          <ComposerSearchDropdown
            v-if="look.skillsChip"
            class="thread-composer-control thread-composer-control--skills"
            :options="skillDropdownOptions"
            :selected-values="selectedSkillPaths"
            placeholder="Skills"
            search-placeholder="Search skills..."
            open-direction="up"
            :disabled="disabled || !activeThreadId || isTurnInProgress || (skills ?? []).length === 0"
            @toggle="onSkillDropdownToggle"
          />

          <ComposerDropdown
            v-if="reasoningOptions.length > 0 && !isPhone && settingsLayout.chips"
            class="thread-composer-control thread-composer-control--reasoning"
            :model-value="selectedReasoningEffort"
            :options="effortChoiceOptions"
            :placeholder="reasoningPlaceholder"
            open-direction="up"
            :disabled="effortPickerDisabled"
            @update:model-value="onReasoningEffortSelect"
          />
        </div>

        <div
          v-if="contextUsageChip && !isPhone && settingsLayout.chips"
          class="thread-composer-context-usage"
          role="img"
          :aria-label="contextUsageAriaLabel"
          :title="contextUsageTooltip"
        >
          <span
            class="thread-composer-context-usage-ring"
            :class="contextUsageToneClass"
            :style="{ '--context-usage-angle': contextUsageAngle }"
            aria-hidden="true"
          >
            <span class="thread-composer-context-usage-ring-core" />
          </span>
          <span v-if="contextUsageChip.percentText" class="thread-composer-context-usage-text" aria-hidden="true">{{ contextUsageChip.percentText }}</span>
        </div>
        <span
          v-if="costText && !isPhone && settingsLayout.chips"
          class="thread-composer-cost"
          :aria-label="`Cost so far: ${costText}`"
          title="What this chat has cost so far"
        >{{ costText }}</span>

        <div class="thread-composer-actions">
          <button
            v-if="dictationState !== 'idle' || isStartingDictation"
            class="thread-composer-dictation-cancel"
            type="button"
            aria-label="Cancel dictation"
            title="Cancel dictation"
            @click="cancelRecording"
          ><X class="thread-composer-mic-icon" aria-hidden="true" /></button>
          <button
            v-if="isDictationSupported"
            class="thread-composer-mic"
            :class="{
              'thread-composer-mic--recording': dictationState === 'recording',
              'thread-composer-mic--transcribing': dictationState === 'transcribing',
            }"
            type="button"
            :aria-label="dictationButtonLabel"
            :aria-pressed="dictationState === 'recording'"
            :title="dictationButtonLabel"
            :disabled="isInteractionDisabled || dictationState === 'transcribing' || isStartingDictation"
            @click="toggleDictation"
          >
            <span v-if="dictationState === 'transcribing'" class="thread-composer-mic-spinner" aria-hidden="true" />
            <IconTablerMicrophone v-else class="thread-composer-mic-icon" />
          </button>

          <button
            v-if="composerButtons.stop"
            class="thread-composer-stop"
            :class="{ 'is-quiet': composerButtons.quietStop }"
            type="button"
            aria-label="Stop"
            title="Stop"
            :disabled="disabled || !activeThreadId || isInterruptingTurn"
            @click="onInterrupt"
          >
            <IconTablerPlayerStopFilled class="thread-composer-stop-icon" />
          </button>

          <button
            v-if="composerButtons.send"
            class="thread-composer-submit"
            type="button"
            :aria-label="sendButtonLabel"
            :title="sendButtonLabel"
            :aria-busy="pendingDictationSend !== null"
            :disabled="!canSend"
            @click="onSubmit('steer')"
          >
            <span v-if="pendingDictationSend" class="thread-composer-mic-spinner" aria-hidden="true" />
            <IconTablerArrowUp v-else class="thread-composer-submit-icon" />
          </button>
        </div>
      </div>
    </div>
    <input
      ref="photoLibraryInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      :disabled="isInteractionDisabled"
      @change="onPhotoLibraryChange"
    />
    <input
      ref="cameraCaptureInputRef"
      class="thread-composer-hidden-input"
      type="file"
      accept="image/*"
      capture="environment"
      :disabled="isInteractionDisabled"
      @change="onCameraCaptureChange"
    />
    <template v-if="isPhone">
      <input
        ref="photoPickerInputRef"
        class="thread-composer-hidden-input"
        type="file"
        accept="image/*"
        multiple
        :disabled="isInteractionDisabled"
        @change="onPhotoLibraryChange"
      />
      <ComposerAddSheet
        v-model:open="isAddSheetOpen"
        :skill-count="skills?.length ?? 0"
        :selected-skill-count="selectedSkills.length"
        :new-chat="newChatAvailable"
        :settings="settingsEntry"
        @camera="pickFromSheet(cameraCaptureInputRef)"
        @photos="pickFromSheet(photoPickerInputRef)"
        @files="pickFromSheet(photoLibraryInputRef)"
        @skills="openSkillsSheet"
        @mention="void startMentionFromSheet()"
        @new-chat="isAddSheetOpen = false; emit('new-chat')"
        @model-and-effort="openModelSheet"
      />
    </template>
    <ComposerSkillsSheet
      v-if="isPhone || isCalmDesk"
      v-model:open="isSkillsSheetOpen"
      :skills="skills ?? []"
      :selected-paths="selectedSkillPaths"
      @toggle="onSheetSkillToggle"
    />
    <ComposerModelSheet
      v-if="!settingsLayout.chips"
      v-model:open="isModelSheetOpen"
      :model-options="modelChoiceOptions"
      :selected-model="selectedModel"
      :selected-model-label="selectedModelLabel"
      :model-disabled="modelPickerDisabled"
      :effort-options="effortChoiceOptions"
      :selected-effort="selectedReasoningEffort"
      :effort-title="reasoningPlaceholder"
      :effort-disabled="effortPickerDisabled"
      @update:model="onModelSelect"
      @update:effort="onReasoningEffortSelect"
    />
    <Teleport to="body">
      <div
        v-if="pendingGoalReplacementObjective.length > 0"
        class="thread-composer-goal-modal-backdrop"
        @click.self="cancelGoalReplacement"
      >
        <form class="thread-composer-goal-modal" @submit.prevent="confirmGoalReplacement">
          <div class="thread-composer-goal-modal-header">
            <h3 class="thread-composer-goal-modal-title">Replace current goal?</h3>
            <p class="thread-composer-goal-modal-copy">
              The chat stays, and what you typed replaces its saved goal.
            </p>
          </div>
          <p class="thread-composer-goal-modal-preview">{{ pendingGoalReplacementObjective }}</p>
          <div class="thread-composer-goal-modal-actions">
            <button class="thread-composer-goal-modal-cancel" type="button" @click="cancelGoalReplacement">
              Cancel
            </button>
            <button class="thread-composer-goal-modal-confirm" type="submit">
              Replace goal
            </button>
          </div>
        </form>
      </div>
    </Teleport>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Blocks, Check, MessageSquare, MessageSquareQuote, Plus, X } from '@lucide/vue'
import type {
  ReasoningEffort,
  ResponseTextAnnotation,
  ThreadGoalStatus,
  UiThreadGoal,
  UiThreadTokenUsage,
} from '../../types/codex'
import { useDictation } from '../../composables/useDictation'
import { useComposerDraftStore } from '../../stores/composerDrafts'
import { effortTitle, type ChatProvider } from '../../utils/chatProvider'
import { formatCostUsd } from '../../utils/chatCost'
import { modelChoices } from '../../utils/modelChoices'
import { composerActions, composerLook, composerPlaceholder, composerSettingsLayout, contextNote, REASONING_EFFORT_LABELS, repliedModelLabel, shortModelLabel, type ReplyModel } from '../../utils/phoneChrome'
import { shouldSubmitComposerWithCommandEnter } from '../../utils/composerKeyboard'
import { SHORTCUT_PLATFORM } from '../../utils/shortcutKeys'
import { settleComposerFocusAfterSubmit } from '../../utils/mobileComposerFocus'
import { createVisibilityAwareInterval } from '../../utils/visibilityAwareInterval'
import type {
  ComposerSelectedSkill,
  ComposerDraftState,
} from '../../utils/composerDrafts'
import {
  getInstalledPlugins,
  searchComposerFiles,
  uploadFile,
  type ComposerFileSuggestion,
  type AvailableModel,
  type FileAttachmentParam,
  type PluginMentionParam,
  type ThreadMentionParam,
} from '../../api/codexGateway'
import { MAX_THREAD_REFERENCE_COUNT } from '../../utils/threadReferences'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import IconTablerArrowUp from '../icons/IconTablerArrowUp.vue'
import IconTablerFilePencil from '../icons/IconTablerFilePencil.vue'
import IconTablerMicrophone from '../icons/IconTablerMicrophone.vue'
import IconTablerPlayerStopFilled from '../icons/IconTablerPlayerStopFilled.vue'
import ComposerDropdown from './ComposerDropdown.vue'
import ComposerSearchDropdown from './ComposerSearchDropdown.vue'
import ComposerSkillPicker from './ComposerSkillPicker.vue'
import DictationField from './DictationField.vue'
import ComposerAddSheet, { type ComposerSettingsEntry } from './chrome/ComposerAddSheet.vue'
import ComposerModelSheet from './chrome/ComposerModelSheet.vue'
import ComposerSettingsChips, { type ComposerContextUsage } from './chrome/ComposerSettingsChips.vue'
import ComposerSkillsSheet from './chrome/ComposerSkillsSheet.vue'

type SkillItem = ComposerSelectedSkill
const GOAL_SLASH_COMMAND_PATH = '__codex-command:goal'
const GOAL_SLASH_COMMAND_PATTERN = /^\/go+al(?:\s+.*)?$/iu
const GOAL_SLASH_COMMAND_PREFIX_PATTERN = /^\/go+al\b/iu
const compactNumberFormatter = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
})

const props = defineProps<{
  activeThreadId: string
  cwd?: string
  models: string[]
  modelOptions?: AvailableModel[]
  provider?: ChatProvider
  selectedModel: string
  selectedReasoningEffort: ReasoningEffort | ''
  skills?: SkillItem[]
  threads?: ThreadMentionParam[]
  threadTokenUsage?: UiThreadTokenUsage | null
  /** An OpenCode chat's spend so far in US dollars, shown beside the context ring; null elsewhere. */
  costUsd?: number | null
  /** The model that wrote the chat's latest reply, which the model chip names over the picked one. */
  replyModel?: ReplyModel | null
  showContextUsage?: boolean
  goal?: UiThreadGoal | null
  isTurnInProgress?: boolean
  isInterruptingTurn?: boolean
  turnActivityLabel?: string
  disabled?: boolean
  sendDisabled?: boolean
  /** Lay out for a phone: Claude Duet's pill, settings chips above it, and sheets for menus. */
  phone?: boolean
  /** Phones: offer "New chat" in the "+" sheet. */
  newChatAvailable?: boolean
  /**
   * A channel's chat or a task's own chat, as App decides it (isCalmChat): Claude Duet's calm
   * composer, with the model and effort in the "+" sheet instead of chips.
   */
  calm?: boolean
  /** What the empty field says instead of naming the agent: "Add a reply" on a task's page. */
  placeholder?: string
}>()

export type FileAttachment = FileAttachmentParam

export type SubmitPayload = {
  text: string
  imageUrls: string[]
  fileAttachments: FileAttachment[]
  responseTextAnnotations: ResponseTextAnnotation[]
  skills: Array<{ name: string; path: string }>
  plugins: PluginMentionParam[]
  threads: ThreadMentionParam[]
  mode: 'steer' | 'queue'
}

const emit = defineEmits<{
  submit: [payload: SubmitPayload]
  interrupt: []
  'set-goal': [payload: { objective: string }]
  'clear-goal': []
  'update-goal-status': [payload: { status: ThreadGoalStatus }]
  'update:selected-model': [modelId: string]
  'update:selected-reasoning-effort': [effort: ReasoningEffort | '']
  'new-chat': []
}>()

const isPhone = computed(() => props.phone === true)
/**
 * Wide screens: a channel's or a task's own chat gets the phone's calm composer too, as Duet's
 * desktop does: the one-line pill of "+", the field, the mic and Send, with no Skills chip and no
 * "@ to mention" hint. Its skills, model and effort sit in the "+" menu.
 */
const isCalmDesk = computed(() => !isPhone.value && props.calm === true)
const look = computed(() => composerLook({ phone: isPhone.value, calm: props.calm === true, skills: props.provider !== 'opencode' }))
/** Duet's one-line pill, which stacks once the message needs more room: phones, and calm chats on wide screens. */
const usesPill = computed(() => look.value.pill)
const composerDraftStore = useComposerDraftStore()
const activeDraft = computed<ComposerDraftState>(() => composerDraftStore.draftFor(props.activeThreadId))
const draft = computed({
  get: () => activeDraft.value.text,
  set: (value: string) => { composerDraftStore.setDraftText(props.activeThreadId, value) },
})
const selectedImages = computed({
  get: () => activeDraft.value.selectedImages,
  set: (value: ComposerDraftState['selectedImages']) => { activeDraft.value.selectedImages = value },
})
const selectedSkills = computed({
  get: () => activeDraft.value.selectedSkills,
  set: (value: ComposerDraftState['selectedSkills']) => { activeDraft.value.selectedSkills = value },
})
const installedPlugins = ref<PluginMentionParam[]>([])
const selectedPlugins = computed({
  get: () => activeDraft.value.selectedPlugins,
  set: (value: ComposerDraftState['selectedPlugins']) => { activeDraft.value.selectedPlugins = value },
})
const selectedThreads = computed({
  get: () => activeDraft.value.selectedThreads,
  set: (value: ComposerDraftState['selectedThreads']) => { activeDraft.value.selectedThreads = value },
})
const fileAttachments = computed({
  get: () => activeDraft.value.fileAttachments,
  set: (value: ComposerDraftState['fileAttachments']) => { activeDraft.value.fileAttachments = value },
})
const mentionedFilePaths = computed<Set<string>>({
  get: () => new Set(activeDraft.value.mentionedFilePaths),
  set: (value) => { activeDraft.value.mentionedFilePaths = [...value] },
})
const responseTextAnnotations = computed({
  get: () => activeDraft.value.responseTextAnnotations,
  set: (value: ComposerDraftState['responseTextAnnotations']) => {
    activeDraft.value.responseTextAnnotations = value
  },
})

let dictationDraftThreadId = ''
const pendingDictationSend = ref<object | null>(null)
watch(() => props.activeThreadId, () => { pendingDictationSend.value = null }, { flush: 'sync' })
const { state: dictationState, statusText: dictationStatus, errorMessage: dictationError, isStarting: isStartingDictation, canRetry: canRetryDictation, retryTranscription, isSupported: isDictationSupported, startRecording, stopRecording, finishRecording, cancelRecording: cancelDictation } = useDictation({
  onTranscript: (text) => {
    const targetDraft = composerDraftStore.draftFor(dictationDraftThreadId || props.activeThreadId)
    targetDraft.text = targetDraft.text ? `${targetDraft.text}\n${text}` : text
    dictationDraftThreadId = ''
  },
})
function cancelRecording(): void {
  pendingDictationSend.value = null
  cancelDictation()
}
const attachMenuRootRef = ref<HTMLElement | null>(null)
const photoLibraryInputRef = ref<HTMLInputElement | null>(null)
const cameraCaptureInputRef = ref<HTMLInputElement | null>(null)
const photoPickerInputRef = ref<HTMLInputElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)
const goalInputRef = ref<InstanceType<typeof DictationField> | null>(null)
/** The goal's mic is recording or transcribing; saving now would leave its words behind. */
const goalDictating = ref(false)
const isAttachMenuOpen = ref(false)
const isAddSheetOpen = ref(false)
const isSkillsSheetOpen = ref(false)
const isModelSheetOpen = ref(false)
const isLoadingPlugins = ref(false)
const pluginLoadError = ref('')
const isSlashMenuOpen = ref(false)
const isGoalEditorOpen = ref(false)
const goalDraft = ref('')
const isGoalObjectiveExpanded = ref(false)
const pendingGoalReplacementObjective = ref('')
const goalProgressNow = ref(Date.now())
const mentionStartIndex = ref<number | null>(null)
const mentionQuery = ref('')
const fileMentionSuggestions = ref<ComposerFileSuggestion[]>([])
const isFileMentionOpen = ref(false)
const fileMentionHighlightedIndex = ref(0)
let fileMentionSearchToken = 0
let fileMentionDebounceTimer: ReturnType<typeof setTimeout> | null = null
let pluginLoadToken = 0
const COMPOSER_INPUT_FALLBACK_MAX_HEIGHT = 180

const allReasoningOptions = (Object.keys(REASONING_EFFORT_LABELS) as ReasoningEffort[])
  .map((value) => ({ value, label: REASONING_EFFORT_LABELS[value] }))
const selectedModelMetadata = computed(() =>
  props.modelOptions?.find((model) => model.id === props.selectedModel) ?? null,
)
const reasoningOptions = computed(() => {
  const model = selectedModelMetadata.value
  if (!model || (model.provider === 'openai' && model.reasoningEfforts.length === 0)) return allReasoningOptions
  return allReasoningOptions.filter((option) => model.reasoningEfforts.includes(option.value))
})
const reasoningPlaceholder = computed(() => effortTitle(selectedModelMetadata.value?.provider ?? props.provider))
const REASONING_DESCRIPTIONS: Record<ReasoningEffort, string> = {
  none: 'Answers without thinking first',
  minimal: 'Barely thinks before answering',
  low: 'Quick answers with light thinking',
  medium: 'Balances speed and depth',
  high: 'Thinks longer on hard problems',
  xhigh: 'Thinks deeper, and takes longer',
  max: 'Thinks as long as it needs',
  ultra: 'The most thinking there is',
}
// The model and effort pickers, with a line of description each: sheet rows on phones, menu rows on wide screens.
const modelChoiceOptions = computed(() => modelChoices(props.models, props.modelOptions ?? []))
const effortChoiceOptions = computed(() => reasoningOptions.value.map((option) => ({
  ...option,
  description: REASONING_DESCRIPTIONS[option.value],
})))
// The model and effort stay put while Claude replies, wherever they are offered.
const modelPickerDisabled = computed(() => Boolean(props.disabled || !props.activeThreadId || props.models.length === 0 || props.isTurnInProgress))
const effortPickerDisabled = computed(() => Boolean(props.disabled || !props.activeThreadId || props.isTurnInProgress))

const goalSlashCommand = computed<SkillItem>(() => ({
  name: 'Goal',
  description: props.goal
    ? 'Edit the goal this chat keeps working toward'
    : 'Set a goal this chat will keep working toward',
  path: GOAL_SLASH_COMMAND_PATH,
}))
// OpenCode chats have no goals yet, so /goal isn't offered there.
const skillOptions = computed<SkillItem[]>(() => [...(props.provider === 'opencode' ? [] : [goalSlashCommand.value]), ...(props.skills ?? [])])
const selectedSkillPaths = computed(() => selectedSkills.value.map((s) => s.path))
const selectedPluginIds = computed(() => new Set(selectedPlugins.value.map((plugin) => plugin.id)))
const selectedThreadMentionIds = computed(() => new Set(selectedThreads.value.map((thread) => thread.id)))
const detachedFileAttachments = computed(() =>
  fileAttachments.value.filter((attachment) => !mentionedFilePaths.value.has(attachment.fsPath)),
)
const skillDropdownOptions = computed(() =>
  (props.skills ?? []).map((s) => ({
    value: s.path,
    label: s.name,
    description: s.description,
  })),
)
const pluginMentionSuggestions = computed(() => {
  // Codex plugins are not available to Claude Code or OpenCode chats.
  if (props.provider && props.provider !== 'openai') return []
  const query = mentionQuery.value.trim().toLocaleLowerCase()
  const matches = query
    ? installedPlugins.value.filter((plugin) =>
        plugin.displayName.toLocaleLowerCase().includes(query)
          || plugin.name.toLocaleLowerCase().includes(query),
      )
    : installedPlugins.value
  return matches.slice(0, 6)
})
const threadMentionSuggestions = computed(() => {
  const query = mentionQuery.value.trim().toLocaleLowerCase()
  return (props.threads ?? [])
    .filter((thread) => thread.id !== props.activeThreadId)
    .filter((thread) => !query || thread.name.toLocaleLowerCase().includes(query))
    .slice(0, 6)
})
type ComposerMentionSuggestion =
  | { kind: 'plugin'; plugin: PluginMentionParam }
  | { kind: 'thread'; thread: ThreadMentionParam }
  | { kind: 'file'; file: ComposerFileSuggestion }
const composerMentionSuggestions = computed<ComposerMentionSuggestion[]>(() => [
  ...pluginMentionSuggestions.value.map((plugin) => ({ kind: 'plugin' as const, plugin })),
  ...threadMentionSuggestions.value.map((thread) => ({ kind: 'thread' as const, thread })),
  ...fileMentionSuggestions.value.map((file) => ({ kind: 'file' as const, file })),
])
const hasDraftContent = computed(() => draft.value.trim().length > 0
  || selectedImages.value.length > 0
  || fileAttachments.value.length > 0
  || responseTextAnnotations.value.length > 0)
const canSubmit = computed(() => {
  if (props.disabled || props.sendDisabled) return false
  if (!props.activeThreadId) return false
  return hasDraftContent.value
})
const isInteractionDisabled = computed(() => props.disabled || !props.activeThreadId)
const canSend = computed(() => {
  if (isInteractionDisabled.value || props.sendDisabled || isStartingDictation.value || pendingDictationSend.value) return false
  return dictationState.value === 'idle' ? canSubmit.value : dictationDraftThreadId === props.activeThreadId
})
const composerButtons = computed(() => composerActions({
  hasContent: hasDraftContent.value,
  isDictating: dictationState.value !== 'idle' || isStartingDictation.value || pendingDictationSend.value !== null,
  isTurnInProgress: props.isTurnInProgress === true,
}, { keepSend: !isPhone.value }))
/**
 * Phones: Claude Duet's one-line pill until the message needs a second line or carries
 * attachments or chips; then the field takes the full width above a row of buttons. Wide screens
 * always use that stacked card.
 */
const draftNeedsLines = ref(false)
const hasInlineItems = computed(() => responseTextAnnotations.value.length > 0
  || selectedImages.value.length > 0
  || detachedFileAttachments.value.length > 0
  || selectedSkills.value.length > 0
  || selectedPlugins.value.length > 0
  || selectedThreads.value.length > 0
  || Boolean(props.goal) || isGoalEditorOpen.value)
const isStacked = computed(() => !usesPill.value || hasInlineItems.value || draftNeedsLines.value)
/** The field's text width in the pill, measured while it shows, for deciding when the text fits it again. */
let pillFieldWidth = 0
let measureContext: CanvasRenderingContext2D | null = null
/** The chosen model's name, or the model that actually answered under that choice. */
const selectedModelLabel = computed(() => repliedModelLabel(props.replyModel, props.selectedModel)
  || modelChoiceOptions.value.find((option) => option.value === props.selectedModel)?.label
  || '')
/** "Opus 5.5" for the model chip; the menu keeps each model's full name. */
const selectedModelChipLabel = computed(() => shortModelLabel(selectedModelLabel.value || 'Model'))
const sendButtonLabel = computed(() => pendingDictationSend.value ? 'Transcribing and sending…'
  : dictationState.value !== 'idle' ? 'Transcribe and send'
  : props.isTurnInProgress ? 'Send while it replies' : 'Send message')
const dictationButtonLabel = computed(() => {
  if (dictationState.value === 'recording') return 'Stop dictation'
  if (dictationState.value === 'transcribing') return 'Transcribing'
  return 'Start dictation'
})

function readComposerInputMaxHeight(input: HTMLTextAreaElement): number {
  const maxHeight = Number.parseFloat(window.getComputedStyle(input).maxHeight)
  return Number.isFinite(maxHeight) && maxHeight > 0 ? maxHeight : COMPOSER_INPUT_FALLBACK_MAX_HEIGHT
}

function measureTextWidth(text: string, style: CSSStyleDeclaration): number {
  measureContext ??= document.createElement('canvas').getContext('2d')
  if (!measureContext) return Number.POSITIVE_INFINITY
  measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  return measureContext.measureText(text).width
}

/** The pill: switch to the stacked layout once the draft wraps in it, and back once it fits again. */
function syncPhoneLines(input: HTMLTextAreaElement): void {
  const text = draft.value
  if (!usesPill.value || !text) {
    draftNeedsLines.value = false
    return
  }
  const style = window.getComputedStyle(input)
  if (!isStacked.value) {
    pillFieldWidth = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const lineHeight = parseFloat(style.lineHeight) || 24
    const textHeight = input.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    if (text.includes('\n') || textHeight > lineHeight * 1.5) draftNeedsLines.value = true
    return
  }
  // Some slack keeps a draft right at the pill's edge from flipping between the two layouts.
  if (draftNeedsLines.value && !text.includes('\n') && pillFieldWidth > 0
    && measureTextWidth(text, style) < pillFieldWidth - 24) draftNeedsLines.value = false
}

function syncComposerInputHeight(): void {
  const input = inputRef.value
  if (!input) return

  input.style.height = 'auto'
  syncPhoneLines(input)
  const maxHeight = readComposerInputMaxHeight(input)
  const nextHeight = Math.min(input.scrollHeight, maxHeight)
  input.style.height = `${nextHeight}px`
  input.style.overflowY = input.scrollHeight > maxHeight + 1 ? 'auto' : 'hidden'
}

function focusComposerAfterThreadChange(): void {
  if (!props.activeThreadId || props.disabled || typeof window === 'undefined') return
  if (document.visibilityState !== 'visible') return
  if (!window.matchMedia('(min-width: 768px) and (pointer: fine)').matches) return
  focusComposer()
}

function focusComposer(): void {
  if (!props.activeThreadId || props.disabled) return
  inputRef.value?.focus({ preventScroll: true })
}

const goalStatusSummary = computed(() => {
  switch (props.goal?.status) {
    case 'active': return 'Working on the goal'
    case 'paused': return 'Goal paused'
    case 'blocked': return 'Goal blocked'
    case 'usageLimited': return 'Goal paused at a usage limit'
    case 'budgetLimited': return 'Goal hit its limit'
    case 'complete': return 'Goal reached'
    default: return ''
  }
})

const goalProgressSummary = computed(() => {
  const goal = props.goal
  if (!goal) return ''
  if (typeof goal.tokenBudget === 'number' && goal.tokenBudget > 0) {
    return `Used ${compactNumberFormatter.format(goal.tokensUsed)} / ${compactNumberFormatter.format(goal.tokenBudget)} tokens`
  }

  const activeDeltaMs = goal.status === 'active'
    ? Math.max(goalProgressNow.value - (goal.updatedAt * 1000), 0)
    : 0
  return `Worked for ${formatGoalDuration((goal.timeUsedSeconds * 1000) + activeDeltaMs)}`
})

const shouldShowGoalExpand = computed(() => (props.goal?.objective.trim().length ?? 0) > 180)

// A wide card adds the hint for "@" and "/" that phones leave to the "+" sheet; a narrow one,
// beside an open review panel, keeps to one line.
const composerRootRef = ref<HTMLFormElement | null>(null)
const composerWidth = ref(0)
let composerResizeObserver: ResizeObserver | null = null
const placeholderText = computed(() => {
  if (!props.activeThreadId) return 'Choose a chat to send a message'
  const name = props.placeholder?.trim() || composerPlaceholder(props.provider)
  // OpenCode chats have no skills or commands, so "/" does nothing there.
  const hint = props.provider === 'opencode' ? '@ to mention' : '@ to mention, / for commands'
  return look.value.mentionHint && composerWidth.value >= 560 ? `${name} · ${hint}` : name
})

const contextUsage = computed(() => {
  const usage = props.threadTokenUsage
  const contextWindow = usage?.modelContextWindow ?? null
  const usedTokens = usage?.last.totalTokens ?? null

  if (contextWindow === null || contextWindow <= 0 || usedTokens === null || usedTokens < 0) {
    return null
  }

  const clampedUsedTokens = Math.min(usedTokens, contextWindow)
  const percent = Math.max(0, Math.min(100, (clampedUsedTokens / contextWindow) * 100))
  const roundedPercent = Math.round(percent)

  return {
    percent,
    roundedPercent,
    usedTokens: clampedUsedTokens,
    contextWindow,
    remainingPercent: Math.max(0, 100 - roundedPercent),
    remainingTokens: Math.max(0, contextWindow - clampedUsedTokens),
  }
})

const shouldShowContextUsageIndicator = computed(() => props.showContextUsage === true && Boolean(props.activeThreadId))

const contextUsageAngle = computed(() => {
  const usage = contextUsage.value
  return `${(usage?.percent ?? 0) * 3.6}deg`
})

const contextUsageAriaLabel = computed(() => {
  const usage = contextUsage.value
  if (!usage) return 'Context usage unavailable'
  return `Context usage: ${usage.roundedPercent}%`
})

const contextUsageStatusLabel = computed(() => {
  const usage = contextUsage.value
  if (!usage) return ''
  if (usage.roundedPercent >= 100) return '100% full'
  return `${usage.roundedPercent}% used (${usage.remainingPercent}% left)`
})

const contextUsageTooltip = computed(() => {
  const usage = contextUsage.value
  if (!usage) return 'Context usage unavailable'
  return `${contextUsageStatusLabel.value} · ${compactNumberFormatter.format(usage.usedTokens)} / ${compactNumberFormatter.format(usage.contextWindow)} tokens used`
})

const contextUsageToneClass = computed(() => {
  const usage = contextUsage.value
  if (!usage) return 'is-unavailable'
  if (usage.roundedPercent >= 95) return 'is-critical'
  if (usage.roundedPercent >= 80) return 'is-warning'
  return 'is-normal'
})

// The context ring with its percentage: in the phone chip row, and in the wide composer's bottom row.
const contextUsageChip = computed<ComposerContextUsage | null>(() => {
  if (!shouldShowContextUsageIndicator.value) return null
  return {
    angle: contextUsageAngle.value,
    tone: contextUsageToneClass.value.replace('is-', '') as ComposerContextUsage['tone'],
    label: contextUsageAriaLabel.value,
    detail: contextUsageTooltip.value,
    percentText: contextUsage.value ? `${contextUsage.value.roundedPercent}%` : '',
  }
})

/** An OpenCode chat's cost so far, "$0.0023"; '' for a free chat and for Codex and Claude chats. */
const costText = computed(() => formatCostUsd(props.costUsd))

const settingsLayout = computed(() => composerSettingsLayout({
  calm: props.calm === true,
  contextPercent: contextUsageChip.value ? contextUsage.value?.roundedPercent ?? null : null,
}))
/** A calm chat's "Model and effort" entry in the "+" sheet or menu, when the chat has a model or effort to pick. */
const settingsEntry = computed<ComposerSettingsEntry | null>(() => {
  if (settingsLayout.value.chips) return null
  if (modelChoiceOptions.value.length === 0 && effortChoiceOptions.value.length === 0) return null
  const modelLabel = selectedModelLabel.value
  const effortLabel = effortChoiceOptions.value.find((option) => option.value === props.selectedReasoningEffort)?.label ?? ''
  const usage = contextUsage.value
  const tone = contextUsageChip.value?.tone
  return {
    summary: [modelLabel ? shortModelLabel(modelLabel) : '', effortLabel, costText.value].filter(Boolean).join(' · ') || 'Default',
    disabled: effortPickerDisabled.value,
    note: settingsLayout.value.contextNote && usage ? contextNote(usage.roundedPercent) : '',
    tone: tone === 'warning' || tone === 'critical' ? tone : 'normal',
  }
})

async function onSubmit(mode: 'steer' | 'queue' = 'steer'): Promise<void> {
  if (!canSend.value) return
  if (dictationState.value !== 'idle') {
    const targetThreadId = props.activeThreadId
    pendingDictationSend.value = {}
    const request = pendingDictationSend.value
    const transcribed = await finishRecording()
    if (pendingDictationSend.value !== request) return
    pendingDictationSend.value = null
    if (!transcribed || props.activeThreadId !== targetThreadId || !canSend.value) return
  }
  if (tryHandleGoalSlashCommand()) return
  const text = draft.value.trim()
  if (!canSubmit.value) return
  const targetThreadId = props.activeThreadId
  const submittedDraft = activeDraft.value
  const submittedContent = JSON.stringify(submittedDraft)
  const payload: SubmitPayload = {
    text,
    imageUrls: selectedImages.value.map((image) => image.url),
    fileAttachments: [...fileAttachments.value],
    responseTextAnnotations: [...responseTextAnnotations.value],
    skills: selectedSkills.value.map((s) => ({ name: s.name, path: s.path })),
    plugins: [...selectedPlugins.value],
    threads: [...selectedThreads.value],
    mode,
  }
  emit('submit', payload)
  if (JSON.stringify(composerDraftStore.draftFor(targetThreadId)) === submittedContent) composerDraftStore.clearDraft(targetThreadId)
  if (props.activeThreadId !== targetThreadId) return
  cancelRecording()
  isAttachMenuOpen.value = false
  isSlashMenuOpen.value = false
  closeFileMention()
  nextTick(() => {
    syncComposerInputHeight()
    settleComposerFocusAfterSubmit(inputRef.value)
  })
}

function formatGoalDuration(durationMs: number): string {
  const safeDurationMs = Math.max(durationMs, 0)
  if (safeDurationMs < 1000) return '0s'
  if (safeDurationMs < 60000) return `${Math.floor(safeDurationMs / 1000)}s`

  const minutes = Math.floor(safeDurationMs / 60000)
  const seconds = Math.floor((safeDurationMs % 60000) / 1000)
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

const goalProgressClock = createVisibilityAwareInterval(() => {
  goalProgressNow.value = Date.now()
}, 1000)

function syncGoalProgressTimer(): void {
  if (props.goal?.status === 'active') goalProgressClock.start()
  else goalProgressClock.stop()
}

function openGoalEditor(objective = ''): void {
  goalDraft.value = objective.trim()
  isGoalEditorOpen.value = true
  nextTick(() => goalInputRef.value?.focus())
}

function closeGoalEditor(): void {
  isGoalEditorOpen.value = false
  goalDraft.value = ''
  nextTick(() => inputRef.value?.focus())
}

function saveGoal(): void {
  const objective = goalDraft.value.trim()
  if (!objective || goalDictating.value) return
  applyGoalObjective(objective)
  closeGoalEditor()
}

function emitGoalStatusUpdate(status: ThreadGoalStatus): void {
  emit('update-goal-status', { status })
}

function onGoalInputKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeGoalEditor()
    return
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    saveGoal()
  }
}

function applyGoalObjective(objective: string): void {
  emit('set-goal', { objective })
  isGoalObjectiveExpanded.value = false
}

function shouldConfirmGoalReplacement(objective: string): boolean {
  const currentObjective = props.goal?.objective.trim() ?? ''
  return currentObjective.length > 0 && currentObjective !== objective
}

function clearComposerAfterGoalCommand(): void {
  composerDraftStore.clearDraft(props.activeThreadId)
  isSlashMenuOpen.value = false
  closeFileMention()
  isAttachMenuOpen.value = false
}

function confirmGoalReplacement(): void {
  const objective = pendingGoalReplacementObjective.value.trim()
  if (!objective) {
    pendingGoalReplacementObjective.value = ''
    return
  }

  pendingGoalReplacementObjective.value = ''
  clearComposerAfterGoalCommand()
  applyGoalObjective(objective)
  nextTick(() => inputRef.value?.focus())
}

function cancelGoalReplacement(): void {
  pendingGoalReplacementObjective.value = ''
  nextTick(() => inputRef.value?.focus())
}

function tryHandleGoalSlashCommand(): boolean {
  const text = draft.value.trim()
  if (!text.startsWith('/') || props.provider === 'opencode') return false
  if (!GOAL_SLASH_COMMAND_PATTERN.test(text)) return false

  const objective = text.replace(GOAL_SLASH_COMMAND_PREFIX_PATTERN, '').trim()
  if (objective.length > 0) {
    if (shouldConfirmGoalReplacement(objective)) {
      pendingGoalReplacementObjective.value = objective
      isSlashMenuOpen.value = false
      closeFileMention()
      return true
    }
    clearComposerAfterGoalCommand()
    applyGoalObjective(objective)
  } else {
    clearComposerAfterGoalCommand()
    openGoalEditor(props.goal?.objective ?? '')
  }
  return true
}

function onInterrupt(): void {
  emit('interrupt')
}

function toggleDictation(): void {
  if (isInteractionDisabled.value || dictationState.value === 'transcribing') return
  if (dictationState.value === 'recording') {
    stopRecording()
    return
  }
  dictationDraftThreadId = props.activeThreadId
  void startRecording()
}

function addResponseAnnotation(annotation: ResponseTextAnnotation): void {
  const text = annotation.text.trim()
  if (!text) return
  responseTextAnnotations.value = [
    ...responseTextAnnotations.value,
    {
      ...annotation,
      text,
      ...(annotation.annotation?.trim() ? { annotation: annotation.annotation.trim() } : { annotation: undefined }),
    },
  ]
  nextTick(() => inputRef.value?.focus({ preventScroll: true }))
}

function removeResponseAnnotation(annotationId: string): void {
  if (editingAnnotationId.value === annotationId) cancelAnnotationEdit()
  composerDraftStore.removeResponseAnnotation(props.activeThreadId, annotationId)
}

// The list edits a comment in place, by typing or voice. It needs no marker in
// the response, so it also works after a reload or for text scrolled away.
const editingAnnotationId = ref('')
const annotationEditText = ref('')
const annotationEditBusy = ref(false)

function startAnnotationEdit(annotation: ResponseTextAnnotation): void {
  editingAnnotationId.value = annotation.id
  annotationEditText.value = annotation.annotation ?? ''
}

function cancelAnnotationEdit(): void {
  editingAnnotationId.value = ''
  annotationEditText.value = ''
}

function saveAnnotationEdit(annotationId: string): void {
  if (annotationEditBusy.value) return
  composerDraftStore.updateResponseAnnotation(props.activeThreadId, annotationId, annotationEditText.value)
  cancelAnnotationEdit()
}

watch(() => props.activeThreadId, cancelAnnotationEdit)

function selectionCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'selection' : 'selections'}`
}

defineExpose({ toggleDictation, addResponseAnnotation, focusComposer })

function onModelSelect(value: string): void {
  emit('update:selected-model', value)
}

function onReasoningEffortSelect(value: string): void {
  emit('update:selected-reasoning-effort', value as ReasoningEffort)
}

function toggleAttachMenu(): void {
  if (isInteractionDisabled.value) return
  if (isPhone.value) {
    isAddSheetOpen.value = true
    return
  }
  isAttachMenuOpen.value = !isAttachMenuOpen.value
}

/** Opens a file picker from the "+" sheet. It has to happen inside the tap, or iOS ignores it. */
function pickFromSheet(input: HTMLInputElement | null): void {
  isAddSheetOpen.value = false
  input?.click()
}

function openSkillsSheet(): void {
  isAddSheetOpen.value = false
  isSkillsSheetOpen.value = true
}

/** A calm chat's "Model and effort", from the "+" sheet or a wide composer's "+" menu. */
function openModelSheet(): void {
  isAddSheetOpen.value = false
  isAttachMenuOpen.value = false
  isModelSheetOpen.value = true
}

function onSheetSkillToggle(skill: SkillItem): void {
  onSkillDropdownToggle(skill.path, !selectedSkillPaths.value.includes(skill.path))
  isSkillsSheetOpen.value = false
}

/**
 * "Mention a chat or file": types "@" and opens the same suggestions as typing it. Focus waits
 * for the sheet to let go of it, and still lands within the tap, so a phone raises its keyboard.
 */
async function startMentionFromSheet(): Promise<void> {
  isAddSheetOpen.value = false
  await nextTick()
  const input = inputRef.value
  if (!input) return
  const text = draft.value
  draft.value = `${text}${text && !/\s$/u.test(text) ? ' ' : ''}@`
  await nextTick()
  input.focus({ preventScroll: true })
  input.setSelectionRange(draft.value.length, draft.value.length)
  syncComposerInputHeight()
  updateFileMentionState()
}

function triggerPhotoLibrary(): void {
  photoLibraryInputRef.value?.click()
}

function triggerCameraCapture(): void {
  cameraCaptureInputRef.value?.click()
}

function removeImage(id: string): void {
  selectedImages.value = selectedImages.value.filter((image) => image.id !== id)
}

function removeSkill(path: string): void {
  selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
}

function removePlugin(pluginId: string): void {
  selectedPlugins.value = selectedPlugins.value.filter((plugin) => plugin.id !== pluginId)
}

function removeThreadMention(threadId: string): void {
  selectedThreads.value = selectedThreads.value.filter((thread) => thread.id !== threadId)
}

async function refreshInstalledPlugins(): Promise<void> {
  const token = ++pluginLoadToken
  isLoadingPlugins.value = true
  pluginLoadError.value = ''
  try {
    const plugins = await getInstalledPlugins(props.cwd)
    if (token !== pluginLoadToken) return
    installedPlugins.value = plugins
    const availableIds = new Set(plugins.map((plugin) => plugin.id))
    selectedPlugins.value = selectedPlugins.value.filter((plugin) => availableIds.has(plugin.id))
  } catch {
    if (token !== pluginLoadToken) return
    if (installedPlugins.value.length === 0) {
      pluginLoadError.value = 'Couldn’t load installed plugins'
    }
  } finally {
    if (token === pluginLoadToken) {
      isLoadingPlugins.value = false
    }
  }
}

function removeFileAttachment(fsPath: string): void {
  fileAttachments.value = fileAttachments.value.filter((a) => a.fsPath !== fsPath)
  if (!mentionedFilePaths.value.has(fsPath)) return
  mentionedFilePaths.value = new Set([...mentionedFilePaths.value].filter((path) => path !== fsPath))
  const token = `@${fsPath}`
  draft.value = draft.value
    .split(token)
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
}

function addFileAttachment(filePath: string, targetThreadId = props.activeThreadId): void {
  const normalized = filePath.replace(/\\/g, '/')
  const targetDraft = composerDraftStore.draftFor(targetThreadId)
  if (targetDraft.fileAttachments.some((a) => a.fsPath === normalized)) return
  const parts = normalized.split('/').filter(Boolean)
  const label = parts[parts.length - 1] ?? normalized
  targetDraft.fileAttachments = [
    ...targetDraft.fileAttachments,
    { label, path: normalized, fsPath: normalized },
  ]
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true
  return /\.(png|jpe?g|gif|webp)$/i.test(file.name)
}

function addFiles(files: FileList | readonly File[] | null): void {
  if (!files || files.length === 0) return
  const targetThreadId = props.activeThreadId
  for (const file of Array.from(files)) {
    if (isImageFile(file)) {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result !== 'string') return
        composerDraftStore.draftFor(targetThreadId).selectedImages.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name: file.name,
          url: reader.result,
        })
      }
      reader.readAsDataURL(file)
    } else {
      void uploadFile(file).then((serverPath) => {
        if (serverPath) addFileAttachment(serverPath, targetThreadId)
      }).catch(() => {})
    }
  }
}

function getClipboardFiles(clipboardData: DataTransfer): File[] {
  const directFiles = Array.from(clipboardData.files)
  const itemFiles = Array.from(clipboardData.items)
    .filter((item) => item.kind === 'file')
    .flatMap((item) => {
      const file = item.getAsFile()
      return file ? [file] : []
    })

  return itemFiles.length > directFiles.length ? itemFiles : directFiles
}

function onInputPaste(event: ClipboardEvent): void {
  const clipboardData = event.clipboardData
  if (!clipboardData) return

  const files = getClipboardFiles(clipboardData).filter((file) => file.size > 0)
  if (files.length === 0) return

  event.preventDefault()
  addFiles(files)
}

function clearInputValue(inputRefEl: HTMLInputElement | null): void {
  if (inputRefEl) inputRefEl.value = ''
}

function onPhotoLibraryChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  addFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onCameraCaptureChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  addFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onInputChange(event: Event): void {
  const input = event.target as HTMLTextAreaElement | null
  if (input && input.value !== draft.value) {
    draft.value = input.value
  }
  syncComposerInputHeight()
  syncMentionAttachmentsFromDraft()
  const text = draft.value
  if (text === '/') {
    isSlashMenuOpen.value = true
  } else if (isSlashMenuOpen.value && !text.startsWith('/')) {
    isSlashMenuOpen.value = false
  }
  updateFileMentionState()
}

function onInputKeydown(event: KeyboardEvent): void {
  if (shouldSubmitComposerWithCommandEnter(event, SHORTCUT_PLATFORM)) {
    event.preventDefault()
    onSubmit('steer')
    return
  }

  if (isFileMentionOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeFileMention()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (composerMentionSuggestions.value.length > 0) {
        fileMentionHighlightedIndex.value =
          (fileMentionHighlightedIndex.value + 1) % composerMentionSuggestions.value.length
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (composerMentionSuggestions.value.length > 0) {
        const size = composerMentionSuggestions.value.length
        fileMentionHighlightedIndex.value = (fileMentionHighlightedIndex.value + size - 1) % size
      }
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      const selected = composerMentionSuggestions.value[fileMentionHighlightedIndex.value]
      if (selected?.kind === 'plugin') {
        applyPluginMention(selected.plugin)
      } else if (selected?.kind === 'thread') {
        applyThreadMention(selected.thread)
      } else if (selected?.kind === 'file') {
        applyFileMention(selected.file)
      } else {
        closeFileMention()
      }
      return
    }
  }

  if (isSlashMenuOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeSlashMenu()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      return
    }
  }
}

function closeSlashMenu(): void {
  isSlashMenuOpen.value = false
  inputRef.value?.focus()
}

function closeFileMention(): void {
  isFileMentionOpen.value = false
  mentionStartIndex.value = null
  mentionQuery.value = ''
  fileMentionSuggestions.value = []
  fileMentionHighlightedIndex.value = 0
}

function updateFileMentionState(): void {
  const input = inputRef.value
  if (!input) {
    closeFileMention()
    return
  }
  const cursor = input.selectionStart ?? draft.value.length
  const beforeCursor = draft.value.slice(0, cursor)
  const match = beforeCursor.match(/(^|\s)(@[^\s@]*)$/)
  if (!match) {
    closeFileMention()
    return
  }

  const mentionToken = match[2] ?? ''
  const mentionOffset = mentionToken.length
  const startIndex = cursor - mentionOffset
  mentionStartIndex.value = startIndex
  mentionQuery.value = mentionToken.slice(1)
  isFileMentionOpen.value = true
  void queueFileMentionSearch()
}

async function queueFileMentionSearch(): Promise<void> {
  if (!isFileMentionOpen.value) return
  const cwd = (props.cwd ?? '').trim()
  if (!cwd) {
    fileMentionSuggestions.value = []
    return
  }
  if (fileMentionDebounceTimer) {
    clearTimeout(fileMentionDebounceTimer)
  }
  const token = ++fileMentionSearchToken
  fileMentionDebounceTimer = setTimeout(async () => {
    try {
      const rows = await searchComposerFiles(cwd, mentionQuery.value, 20)
      if (!isFileMentionOpen.value || token !== fileMentionSearchToken) return
      fileMentionSuggestions.value = rows
      fileMentionHighlightedIndex.value = 0
    } catch {
      if (!isFileMentionOpen.value || token !== fileMentionSearchToken) return
      fileMentionSuggestions.value = []
    }
  }, 120)
}

function applyPluginMention(plugin: PluginMentionParam): void {
  if (!selectedPluginIds.value.has(plugin.id)) {
    selectedPlugins.value = [...selectedPlugins.value, plugin]
  }
  clearActiveMentionToken()
}

function applyThreadMention(thread: ThreadMentionParam): void {
  if (
    !selectedThreadMentionIds.value.has(thread.id)
    && selectedThreads.value.length < MAX_THREAD_REFERENCE_COUNT
  ) {
    selectedThreads.value = [...selectedThreads.value, thread]
  }
  clearActiveMentionToken()
}

function clearActiveMentionToken(): void {
  const input = inputRef.value
  const start = mentionStartIndex.value
  if (start !== null && input) {
    const cursor = input.selectionStart ?? draft.value.length
    let before = draft.value.slice(0, start)
    let after = draft.value.slice(cursor)
    if (before.length === 0) {
      after = after.replace(/^\s+/u, '')
    } else if (/\s$/u.test(before) && /^\s/u.test(after)) {
      after = after.replace(/^\s+/u, '')
    } else if (after.length > 0 && !/\s$/u.test(before) && !/^\s/u.test(after)) {
      before += ' '
    }
    draft.value = `${before}${after}`
    const nextCursor = before.length
    closeFileMention()
    nextTick(() => {
      input.focus()
      input.setSelectionRange(nextCursor, nextCursor)
      syncComposerInputHeight()
    })
    return
  }

  closeFileMention()
  nextTick(() => input?.focus())
}

function applyFileMention(suggestion: ComposerFileSuggestion): void {
  const input = inputRef.value
  const start = mentionStartIndex.value
  if (start !== null && input) {
    const cursor = input.selectionStart ?? draft.value.length
    const before = draft.value.slice(0, start)
    const after = draft.value.slice(cursor)
    const mentionText = `@${suggestion.path}`
    const trailingSpace = after.length === 0 || !/^\s/u.test(after) ? ' ' : ''
    draft.value = `${before}${mentionText}${trailingSpace}${after}`
    const nextCursor = before.length + mentionText.length + trailingSpace.length
    mentionedFilePaths.value = new Set([...mentionedFilePaths.value, suggestion.path])
    addFileAttachment(suggestion.path)
    closeFileMention()
    nextTick(() => {
      input.focus()
      input.setSelectionRange(nextCursor, nextCursor)
      syncComposerInputHeight()
    })
    return
  }
  addFileAttachment(suggestion.path)
  closeFileMention()
  nextTick(() => input?.focus())
}

function syncMentionAttachmentsFromDraft(): void {
  if (mentionedFilePaths.value.size === 0) return
  const retainedPaths = new Set(
    [...mentionedFilePaths.value].filter((path) => draft.value.includes(`@${path}`)),
  )
  if (retainedPaths.size === mentionedFilePaths.value.size) return
  const removedPaths = new Set(
    [...mentionedFilePaths.value].filter((path) => !retainedPaths.has(path)),
  )
  mentionedFilePaths.value = retainedPaths
  fileAttachments.value = fileAttachments.value.filter((attachment) => !removedPaths.has(attachment.fsPath))
}

function getMentionFileName(path: string): string {
  const idx = path.lastIndexOf('/')
  if (idx < 0) return path
  return path.slice(idx + 1)
}

function getMentionDirName(path: string): string {
  const idx = path.lastIndexOf('/')
  if (idx <= 0) return ''
  return path.slice(0, idx)
}

function getFileExtension(path: string): string {
  const base = getMentionFileName(path)
  const idx = base.lastIndexOf('.')
  if (idx <= 0) return ''
  return base.slice(idx + 1).toLowerCase()
}

function getMentionBadgeText(path: string): string {
  const ext = getFileExtension(path)
  if (ext === 'ts') return 'TS'
  if (ext === 'tsx') return 'TSX'
  if (ext === 'js') return 'JS'
  if (ext === 'jsx') return 'JSX'
  if (ext === 'json') return '{}'
  return ''
}

function getMentionBadgeClass(path: string): string {
  const ext = getFileExtension(path)
  if (ext.startsWith('ts')) return 'ts'
  if (ext.startsWith('js')) return 'js'
  if (ext === 'json') return 'json'
  return 'default'
}

function isMarkdownFile(path: string): boolean {
  const ext = getFileExtension(path)
  return ext === 'md' || ext === 'mdx'
}

function onSlashSkillSelect(skill: SkillItem): void {
  if (skill.path === GOAL_SLASH_COMMAND_PATH) {
    draft.value = ''
    isSlashMenuOpen.value = false
    closeFileMention()
    openGoalEditor(props.goal?.objective ?? '')
    return
  }
  if (!selectedSkills.value.some((s) => s.path === skill.path)) {
    selectedSkills.value = [...selectedSkills.value, skill]
  }
  draft.value = draft.value.startsWith('/') ? '' : draft.value
  isSlashMenuOpen.value = false
  inputRef.value?.focus()
}

function onSkillDropdownToggle(path: string, checked: boolean): void {
  if (checked) {
    const skill = (props.skills ?? []).find((s) => s.path === path)
    if (skill && !selectedSkills.value.some((s) => s.path === path)) {
      selectedSkills.value = [...selectedSkills.value, skill]
    }
  } else {
    selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
  }
}

function onDocumentClick(event: MouseEvent): void {
  if (!isAttachMenuOpen.value) return
  const root = attachMenuRootRef.value
  if (!root) return
  const target = event.target as Node | null
  if (!target || root.contains(target)) return
  isAttachMenuOpen.value = false
}

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && composerRootRef.value) {
    composerResizeObserver = new ResizeObserver(([entry]) => { composerWidth.value = entry?.contentRect.width ?? 0 })
    composerResizeObserver.observe(composerRootRef.value)
  }
  document.addEventListener('click', onDocumentClick)
  syncGoalProgressTimer()
  syncComposerInputHeight()
  void refreshInstalledPlugins()
})

onBeforeUnmount(() => {
  composerResizeObserver?.disconnect()
  pendingDictationSend.value = null
  document.removeEventListener('click', onDocumentClick)
  pluginLoadToken += 1
  if (fileMentionDebounceTimer) {
    clearTimeout(fileMentionDebounceTimer)
  }
  goalProgressClock.stop()
})

watch(
  () => props.activeThreadId,
  () => {
    goalDraft.value = ''
    isGoalEditorOpen.value = false
    isGoalObjectiveExpanded.value = false
    pendingGoalReplacementObjective.value = ''
    isAttachMenuOpen.value = false
    isAddSheetOpen.value = false
    isSkillsSheetOpen.value = false
    isModelSheetOpen.value = false
    isSlashMenuOpen.value = false
    closeFileMention()
    nextTick(() => {
      syncComposerInputHeight()
      focusComposerAfterThreadChange()
    })
  },
)

watch(draft, () => nextTick(syncComposerInputHeight))
watch(isStacked, () => nextTick(syncComposerInputHeight))

watch(
  () => props.cwd,
  () => {
    void refreshInstalledPlugins()
    if (isFileMentionOpen.value) {
      void queueFileMentionSearch()
    }
  },
)

watch(
  () => [props.goal?.status, props.goal?.updatedAt] as const,
  () => {
    syncGoalProgressTimer()
    if (!props.goal) {
      isGoalObjectiveExpanded.value = false
      pendingGoalReplacementObjective.value = ''
      if (!isGoalEditorOpen.value) {
        goalDraft.value = ''
      }
      return
    }
    if (!isGoalEditorOpen.value) {
      goalDraft.value = ''
    }
  },
)
</script>

<style scoped>
@reference "tailwindcss";

.thread-composer {
  @apply w-full mx-auto px-3 pb-2.5 sm:px-5 sm:pb-0;
  /* As wide as the conversation column above it. */
  max-width: calc(var(--chat-column-width) + 2.5rem);
  container-type: inline-size;
  padding-bottom: max(var(--thread-composer-bottom-clearance, 0.875rem), env(safe-area-inset-bottom));
}

@media (min-width: 640px) {
  .thread-composer {
    padding-bottom: 0;
  }
}

:global(.desktop-layout.is-keyboard-open) {
  --thread-composer-bottom-clearance: 0.375rem;
  /* The keyboard covers the home indicator, so the phone pill needs no inset under it. */
  --duet-composer-bottom: 8px;
}

/* Claude Duet's composer card: the field on top, a row of round buttons and setting chips below. */
.thread-composer-shell {
  @apply relative;
  padding: 8px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-soft), 0 6px 24px rgba(20, 20, 19, 0.06);
  transition: box-shadow 160ms ease;
}

.thread-composer-shell:focus-within {
  box-shadow: 0 0 0 1px var(--border-strong), 0 8px 28px rgba(20, 20, 19, 0.08);
}

.thread-composer-response-annotations {
  @apply mb-2 flex flex-wrap;
}

.thread-composer-response-annotations-trigger {
  @apply inline-flex h-8 items-center gap-1.5 rounded-full border-0 px-3 text-[13px] font-medium transition;
  background: var(--surface-active);
  color: var(--text-primary);
}

.thread-composer-response-annotations-trigger:hover {
  background: var(--surface-hover);
}

.thread-composer-response-annotations-trigger-icon {
  @apply h-3.5 w-3.5 shrink-0;
  color: var(--text-tertiary);
}

:global(.thread-composer-response-annotations-popover) {
  width: min(23rem, calc(100vw - 1rem)) !important;
  max-height: min(24rem, 60vh);
  gap: 0 !important;
  overflow: hidden;
  padding: 0 !important;
  border: 0;
  border-radius: var(--radius-popover) !important;
  background: var(--surface-card) !important;
  color: var(--text-primary) !important;
  box-shadow: var(--shadow-popover) !important;
}

:global(.thread-composer-response-annotations-header) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.625rem 0.75rem;
  border-bottom: 1px solid var(--border-soft);
  font-size: 0.75rem;
  font-weight: 600;
}

:global(.thread-composer-response-annotations-list) {
  display: flex;
  max-height: min(20rem, 52vh);
  flex-direction: column;
  gap: 0.25rem;
  overflow-y: auto;
  padding: 0.375rem;
}

:global(.thread-composer-response-annotation) {
  display: flex;
  gap: 0.5rem;
  margin: 0;
  padding: 0.5rem;
  border-left: 2px solid var(--border-strong);
}

:global(.thread-composer-response-annotation-content) {
  min-width: 0;
  flex: 1;
}

:global(.thread-composer-response-annotation-quote) {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 0.75rem;
  line-height: 1.125rem;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

:global(.thread-composer-response-annotation-comment) {
  margin: 0.25rem 0 0;
  color: var(--text-primary);
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.125rem;
  white-space: pre-wrap;
}

:global(.thread-composer-response-annotation-remove) {
  flex: none;
  color: var(--text-tertiary) !important;
}

:global(.thread-composer-response-annotation-edit) {
  margin-top: 0.25rem;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-secondary);
  font-size: 0.75rem;
  text-decoration: underline;
  text-underline-offset: 2px;
}

:global(.thread-composer-response-annotation-edit:hover) {
  color: var(--text-primary);
}

:global(.thread-composer-response-annotation-editor) {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  margin-top: 0.375rem;
}

:global(.thread-composer-response-annotation-editor-actions) {
  display: flex;
  justify-content: flex-end;
  gap: 0.375rem;
}

@media (pointer: coarse) {
  :global(.thread-composer-response-annotation-edit) {
    min-height: 2.75rem;
  }

  :global(.thread-composer-response-annotation-editor-actions button) {
    min-height: 2.75rem;
  }
}

.thread-composer-attachments {
  @apply mb-2 flex flex-wrap gap-2;
}

.thread-composer-attachment {
  @apply relative h-16 w-16 overflow-hidden;
  border-radius: 14px;
  background: var(--surface-muted);
}

.thread-composer-attachment-image {
  @apply h-full w-full object-cover;
}

.thread-composer-attachment-remove {
  @apply absolute right-1 top-1 inline-flex h-[22px] w-[22px] items-center justify-center rounded-full border-0 text-xs leading-none;
  background: rgba(20, 20, 19, 0.72);
  color: #ffffff;
}

.thread-composer-file-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.thread-composer-file-chip-icon {
  @apply h-3.5 w-3.5 shrink-0;
  color: var(--text-tertiary);
}

.thread-composer-file-chip-name {
  @apply truncate max-w-40 font-mono;
}

.thread-composer-file-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-xs leading-none p-0 transition;
  color: var(--text-tertiary);
}

.thread-composer-file-chip-remove:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-skill-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-skill-chip {
  @apply inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-primary);
}

.thread-composer-skill-chip-name {
  @apply font-medium;
}

.thread-composer-skill-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-xs leading-none p-0 transition;
  color: var(--text-tertiary);
}

.thread-composer-skill-chip-remove:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-plugin-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-plugin-chip {
  @apply inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-primary);
}

.thread-composer-plugin-chip-icon {
  @apply h-3.5 w-3.5 shrink-0;
  color: var(--text-tertiary);
}

.thread-composer-plugin-chip-name {
  @apply font-medium;
}

.thread-composer-plugin-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent p-0 text-xs leading-none transition;
  color: var(--text-tertiary);
}

.thread-composer-plugin-chip-remove:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-thread-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-thread-chip {
  @apply inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-xs;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-primary);
}

.thread-composer-thread-chip-icon {
  @apply h-3.5 w-3.5 shrink-0;
  color: var(--text-tertiary);
}

.thread-composer-thread-chip-name {
  @apply max-w-48 truncate font-medium;
}

.thread-composer-thread-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0 text-xs leading-none transition;
  color: var(--text-tertiary);
}

.thread-composer-thread-chip-remove:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-goal-card {
  @apply mb-2 rounded-xl border px-3 py-2;
  background: var(--surface-muted);
  border-color: var(--border-soft);
  color: var(--text-primary);
}

.thread-composer-goal-header {
  @apply flex flex-wrap items-start justify-between gap-2;
}

.thread-composer-goal-summary {
  @apply flex min-w-0 flex-wrap items-center gap-2;
}

.thread-composer-goal-badge {
  @apply inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide;
  background: var(--surface-active);
  color: var(--text-primary);
}

.thread-composer-goal-status {
  @apply text-sm font-medium;
  color: var(--text-primary);
}

.thread-composer-goal-progress {
  @apply text-xs font-medium;
  color: var(--text-muted);
}

.thread-composer-goal-actions {
  @apply flex flex-wrap items-center gap-1;
}

.thread-composer-goal-action {
  @apply inline-flex items-center rounded-md border px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50;
  background: var(--surface-elevated);
  border-color: var(--border-soft);
  color: var(--text-secondary);
}

.thread-composer-goal-action:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-goal-action--danger {
  border-color: color-mix(in srgb, var(--status-danger) 35%, transparent);
  color: var(--status-danger);
}

.thread-composer-goal-objective {
  @apply mt-2 whitespace-pre-wrap text-sm;
  color: var(--text-primary);
}

.thread-composer-goal-objective.is-collapsed {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.thread-composer-goal-expand {
  @apply mt-1 text-xs font-medium transition;
  color: var(--text-secondary);
}

.thread-composer-goal-expand:hover {
  color: var(--text-primary);
}

.thread-composer-goal-input {
  @apply mt-2 w-full;
}

.thread-composer-goal-input :deep([data-dictation-target]) {
  @apply w-full min-h-[5.5rem] rounded-lg border py-2 pl-3 pr-12 text-base sm:text-sm outline-none resize-y;
  background: var(--surface-elevated);
  border-color: var(--border-soft);
  color: var(--text-primary);
}

.thread-composer-goal-input :deep([data-dictation-target]:focus-visible) {
  border-color: var(--border-strong);
  box-shadow: none;
}

.thread-composer-goal-editor-actions {
  @apply mt-2 flex flex-wrap items-center gap-2;
}

.thread-composer-goal-save {
  @apply inline-flex items-center rounded-md border-0 px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50;
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.thread-composer-goal-save:hover {
  filter: brightness(0.92);
}

.thread-composer-goal-cancel {
  @apply inline-flex items-center rounded-md border px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50;
  background: var(--surface-elevated);
  border-color: var(--border-soft);
  color: var(--text-secondary);
}

.thread-composer-goal-cancel:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-goal-modal-backdrop {
  @apply fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center;
  background: var(--overlay);
}

.thread-composer-goal-modal {
  @apply w-full max-w-md p-5;
  border-radius: var(--radius-card);
  background: var(--surface-sheet);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
}

.thread-composer-goal-modal-header {
  @apply flex flex-col gap-1;
}

.thread-composer-goal-modal-title {
  @apply text-lg font-semibold;
  color: var(--text-primary);
}

.thread-composer-goal-modal-copy {
  @apply text-sm;
  color: var(--text-secondary);
}

.thread-composer-goal-modal-preview {
  @apply mt-3 rounded-xl px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap;
  background: var(--surface-muted);
  color: var(--text-primary);
}

.thread-composer-goal-modal-actions {
  @apply mt-4 flex flex-wrap items-center justify-end gap-2;
}

.thread-composer-goal-modal-cancel {
  @apply inline-flex items-center rounded-md border px-3 py-1.5 text-sm font-medium transition;
  background: var(--surface-elevated);
  border-color: var(--border-soft);
  color: var(--text-secondary);
}

.thread-composer-goal-modal-cancel:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-goal-modal-confirm {
  @apply inline-flex items-center rounded-md border-0 px-3 py-1.5 text-sm font-medium transition;
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.thread-composer-goal-modal-confirm:hover {
  filter: brightness(0.92);
}

.thread-composer-input-wrap {
  @apply relative;
}

.thread-composer-file-mentions {
  @apply absolute left-0 right-0 bottom-[calc(100%+12px)] z-40 max-h-64 overflow-y-auto p-1.5;
  border-radius: var(--radius-popover);
  background: var(--surface-card);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}

.thread-composer-file-mention-section {
  @apply px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide;
  color: var(--text-muted);
}

.thread-composer-file-mention-row {
  @apply flex w-full items-center gap-2.5 border-0 bg-transparent px-2.5 py-2 text-left text-sm transition;
  border-radius: 10px;
  color: var(--text-secondary);
}

.thread-composer-file-mention-row:hover,
.thread-composer-file-mention-row.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-file-mention-plugin-icon {
  @apply h-4 w-4 shrink-0;
  color: var(--text-tertiary);
}

.thread-composer-file-mention-check {
  @apply ml-auto h-4 w-4 shrink-0;
  color: var(--accent);
}

.thread-composer-file-mention-icon-badge {
  @apply inline-flex h-5 min-w-5 items-center justify-center rounded px-1 text-[9px] font-semibold leading-none;
}

.thread-composer-file-mention-icon-badge.is-ts,
.thread-composer-file-mention-icon-badge.is-js,
.thread-composer-file-mention-icon-badge.is-json {
  background: var(--surface-active);
  color: var(--text-secondary);
}

.thread-composer-file-mention-icon-markdown {
  @apply inline-flex h-5 min-w-5 items-center justify-center text-sm leading-none;
  color: var(--text-secondary);
}

.thread-composer-file-mention-icon-file {
  @apply h-4 w-4;
  color: var(--text-tertiary);
}

.thread-composer-file-mention-text {
  @apply flex min-w-0 flex-1 items-baseline gap-2;
}

.thread-composer-file-mention-name {
  @apply truncate;
  color: var(--text-primary);
}

.thread-composer-file-mention-dir {
  @apply truncate;
  color: var(--text-tertiary);
}

.thread-composer-file-mention-empty {
  @apply px-2.5 py-2 text-sm;
  color: var(--text-tertiary);
}

.thread-composer-input {
  @apply block w-full min-w-0 border-0 bg-transparent outline-none transition resize-none;
  min-height: 2.75rem;
  max-height: min(16rem, 40dvh);
  padding: 8px 10px 6px;
  color: var(--text-primary);
  font-size: 0.9375rem;
  line-height: 1.5rem;
  scrollbar-gutter: stable;
}

.thread-composer-input::placeholder {
  color: var(--text-tertiary);
}

/* An empty composer keeps its placeholder ("Message <a long channel name>") to one line, ending in "…". */
.thread-composer-input:placeholder-shown {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thread-composer-input:placeholder-shown::placeholder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thread-composer-input:focus {
  @apply ring-0;
}

.thread-composer-input:disabled {
  @apply cursor-not-allowed;
  background: transparent;
  color: var(--text-tertiary);
}

.thread-composer-dictation-status {
  @apply m-0 px-1 text-xs;
  color: var(--text-secondary);
}

.thread-composer-controls {
  @apply mt-1 flex min-w-0 flex-nowrap items-center gap-1.5;
}

.thread-composer-option-strip {
  @apply flex min-w-0 flex-1 basis-auto items-center gap-1 overflow-visible;
}

.thread-composer-attach {
  @apply relative inline-flex shrink-0 items-center gap-1;
}

.thread-composer-attach-trigger {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-transparent transition disabled:cursor-not-allowed;
  color: var(--text-secondary);
}

.thread-composer-attach-trigger:disabled {
  color: var(--text-faint);
}

@media (hover: hover) {
  .thread-composer-attach-trigger:hover:not(:disabled) {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

.thread-composer-attach-icon {
  width: 20px;
  height: 20px;
  stroke-width: 1.75;
}

/* Wide screens keep the "+" menu as a popover card. */
.thread-composer-attach-menu {
  @apply absolute bottom-12 left-0 z-20 min-w-48 p-1.5;
  border-radius: var(--radius-popover);
  background: var(--surface-card);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}

.thread-composer-attach-menu--plugins {
  width: min(20rem, calc(100vw - 1rem));
  padding: 0.375rem;
}

.thread-composer-attach-item {
  @apply block w-full border-0 bg-transparent px-3 py-2 text-left text-sm transition disabled:cursor-not-allowed;
  border-radius: 10px;
  color: var(--text-primary);
}

.thread-composer-attach-item:hover:not(:disabled) {
  background: var(--surface-hover);
}

.thread-composer-attach-item:disabled {
  color: var(--text-faint);
}

/* A calm chat's model and effort, under the attachments. */
.thread-composer-attach-settings {
  @apply mt-1.5 border-t pt-1.5;
  border-color: var(--border-soft);
}

.thread-composer-attach-item--settings {
  @apply flex flex-col items-start gap-0.5;
}

.thread-composer-attach-item-detail {
  @apply text-xs;
  color: var(--text-tertiary);
}

/* Wide enough to keep the note to two lines; the menu grows to fit it. */
.thread-composer-attach-note {
  @apply m-0 px-3 pb-1.5 pt-0.5 text-xs leading-snug;
  width: 16rem;
  color: var(--text-tertiary);
}

.thread-composer-attach-note.is-warning {
  color: var(--status-attention);
}

.thread-composer-attach-note.is-critical {
  color: var(--status-danger);
}

.thread-composer-attach-item--plugins {
  @apply mt-1 flex items-center justify-between border-t pt-2;
  border-color: var(--border-soft);
}

.thread-composer-attach-item-label {
  @apply inline-flex min-w-0 items-center gap-2;
}

.thread-composer-attach-item-icon {
  @apply h-4 w-4 shrink-0;
  color: var(--text-tertiary);
}

.thread-composer-attach-item-count {
  @apply inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold;
  background: var(--surface-active);
  color: var(--text-secondary);
}

.thread-composer-plugin-menu-header {
  @apply flex h-8 items-center gap-1 px-1 text-sm font-semibold;
  color: var(--text-primary);
}

.thread-composer-plugin-menu-back {
  @apply inline-flex h-7 w-7 items-center justify-center rounded-md border-0 bg-transparent transition;
  color: var(--text-secondary);
}

.thread-composer-plugin-menu-back:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-composer-plugin-menu-back svg {
  @apply h-4 w-4;
}

.thread-composer-plugin-search {
  @apply mb-1 flex items-center gap-2 rounded-lg border px-2;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-tertiary);
}

.thread-composer-plugin-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-soft);
}

.thread-composer-plugin-search-icon {
  @apply h-4 w-4 shrink-0;
}

.thread-composer-plugin-search input {
  @apply h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-sm outline-none;
  color: var(--text-primary);
}

.thread-composer-plugin-search input::placeholder {
  color: var(--text-muted);
}

.thread-composer-plugin-list {
  @apply flex max-h-64 flex-col overflow-y-auto;
}

.thread-composer-plugin-option {
  @apply flex w-full items-start gap-2 rounded-lg border-0 bg-transparent px-2 py-2 text-left transition;
  color: var(--text-primary);
}

.thread-composer-plugin-option:hover,
.thread-composer-plugin-option.is-selected {
  background: var(--surface-hover);
}

.thread-composer-plugin-option-icon {
  @apply mt-0.5 h-4 w-4 shrink-0;
  color: var(--text-tertiary);
}

.thread-composer-plugin-option-copy {
  @apply flex min-w-0 flex-1 flex-col;
}

.thread-composer-plugin-option-name {
  @apply truncate text-sm font-medium;
}

.thread-composer-plugin-option-description {
  @apply line-clamp-2 text-xs leading-4;
  color: var(--text-muted);
}

.thread-composer-plugin-option-check {
  @apply mt-0.5 h-4 w-4 shrink-0;
  color: var(--accent);
}

.thread-composer-plugin-menu-message {
  @apply m-0 px-2 py-4 text-center text-xs;
  color: var(--text-muted);
}

.thread-composer-plugin-menu-message.is-error {
  color: var(--status-danger);
}

.thread-composer-control {
  @apply min-w-0 shrink;
}

.thread-composer-control--model {
  @apply flex-none;
  max-width: 12rem;
}

.thread-composer-control--reasoning {
  @apply flex-none;
}

.thread-composer-control :deep(.composer-dropdown-trigger),
.thread-composer-control :deep(.search-dropdown-trigger) {
  @apply w-full max-w-full;
}

.thread-composer-control :deep(.composer-dropdown-value),
.thread-composer-control :deep(.search-dropdown-value) {
  @apply min-w-0 truncate;
}

/* The context ring and its percentage, as in the phone's chip row. */
.thread-composer-context-usage {
  @apply inline-flex shrink-0 items-center gap-1.5 px-1.5 text-xs tabular-nums;
  color: var(--text-tertiary);
}

/* An OpenCode chat's cost so far, quiet beside the ring. */
.thread-composer-cost {
  @apply shrink-0 px-1 text-xs tabular-nums;
  color: var(--text-tertiary);
}

.thread-composer-context-usage-ring {
  @apply relative block h-4 w-4 rounded-full;
  background:
    conic-gradient(var(--context-usage-color, currentColor) 0deg var(--context-usage-angle), var(--surface-active) var(--context-usage-angle) 360deg);
}

.thread-composer-context-usage-ring-core {
  @apply absolute inset-[3px] rounded-full;
  background: var(--surface-card);
}

.thread-composer-context-usage-ring.is-normal {
  --context-usage-color: var(--text-secondary);
}

.thread-composer-context-usage-ring.is-unavailable {
  --context-usage-color: transparent;
  opacity: 0.72;
}

.thread-composer-context-usage-ring.is-warning {
  --context-usage-color: var(--status-attention);
}

.thread-composer-context-usage-ring.is-critical {
  --context-usage-color: var(--status-danger);
}

.thread-composer-actions {
  @apply ml-auto flex shrink-0 items-center gap-1;
}

/* The mic and dictation's cancel: quiet round buttons. */
.thread-composer-mic,
.thread-composer-dictation-cancel {
  @apply relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-transparent transition disabled:cursor-not-allowed;
  color: var(--text-secondary);
}

.thread-composer-mic:disabled {
  color: var(--text-faint);
}

@media (hover: hover) {
  .thread-composer-mic:hover:not(:disabled),
  .thread-composer-dictation-cancel:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

.thread-composer-mic.thread-composer-mic--recording,
.thread-composer-mic.thread-composer-mic--recording:hover {
  padding: 3px;
  background-color: var(--status-danger);
  background-clip: content-box;
  color: #ffffff;
  animation: thread-composer-mic-pulse 1.35s ease-in-out infinite;
}

.thread-composer-mic.thread-composer-mic--transcribing,
.thread-composer-mic.thread-composer-mic--transcribing:hover,
.thread-composer-mic.thread-composer-mic--transcribing:disabled {
  background-color: transparent;
  color: var(--status-attention);
}

.thread-composer-mic-icon {
  @apply h-5 w-5;
}

.thread-composer-mic-spinner {
  @apply h-4.5 w-4.5 rounded-full border-2 border-current border-t-transparent;
  animation: thread-composer-mic-spin 0.8s linear infinite;
}

@keyframes thread-composer-mic-pulse {
  0%, 100% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--status-danger) 32%, transparent);
  }
  50% {
    box-shadow: 0 0 0 5px transparent;
  }
}

@keyframes thread-composer-mic-spin {
  to {
    transform: rotate(360deg);
  }
}

/*
 * Send and Stop: a filled circle, white with a dark glyph in dark mode and near-black in light
 * mode. While a steering message is ready, Send is the filled one and Stop steps back to a quiet
 * round button beside it.
 */
.thread-composer-submit,
.thread-composer-stop {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 transition disabled:cursor-not-allowed;
  background-color: var(--text-primary);
  background-clip: content-box;
  color: var(--content-bg);
}

.thread-composer-submit:disabled,
.thread-composer-stop:disabled {
  opacity: 0.35;
}

@media (hover: hover) {
  .thread-composer-submit:hover:not(:disabled),
  .thread-composer-stop:hover:not(:disabled) {
    opacity: 0.86;
  }
}

.thread-composer-stop.is-quiet {
  padding: 3px;
  background-color: var(--surface-active);
  color: var(--text-primary);
}

.thread-composer-submit-icon {
  @apply h-[18px] w-[18px];
}

.thread-composer-stop-icon {
  @apply h-3.5 w-3.5;
}

.thread-composer-stop.is-quiet .thread-composer-stop-icon {
  @apply h-3 w-3;
}

/* A narrow card, beside an open review panel: the setting chips tighten, then wrap. */
@container (max-width: 560px) {
  .thread-composer-shell.is-card .thread-composer-context-usage-text {
    display: none;
  }

  .thread-composer-shell.is-card .thread-composer-option-strip {
    gap: 0;
  }

  .thread-composer-shell.is-card .thread-composer-control :deep(.composer-dropdown-trigger),
  .thread-composer-shell.is-card .thread-composer-control :deep(.search-dropdown-trigger) {
    padding-left: 0.5rem;
    padding-right: 0.375rem;
  }
}

@container (max-width: 440px) {
  .thread-composer-shell.is-card .thread-composer-option-strip {
    flex-wrap: wrap;
  }
}

/* Touch screens wide enough for the card still get finger-sized buttons. */
@media (pointer: coarse) {
  .thread-composer-shell.is-card :is(.thread-composer-attach-trigger, .thread-composer-mic, .thread-composer-dictation-cancel, .thread-composer-submit, .thread-composer-stop) {
    width: 44px;
    height: 44px;
  }

  .thread-composer-shell.is-card :is(.thread-composer-submit, .thread-composer-stop) {
    padding: 4px;
  }
}

.thread-composer-hidden-input {
  @apply hidden;
}

/*
 * Inside the card or the phone pill, what goes with the message rides above the field as small
 * rounded tokens.
 */
.thread-composer-shell:is(.is-duet, .is-card) > :is(
  .thread-composer-response-annotations,
  .thread-composer-attachments,
  .thread-composer-file-chips,
  .thread-composer-skill-chips,
  .thread-composer-plugin-chips,
  .thread-composer-thread-chips,
  .thread-composer-goal-card
) {
  margin: 4px 4px 6px;
}

.thread-composer-shell:is(.is-duet, .is-card) :is(
  .thread-composer-file-chip,
  .thread-composer-skill-chip,
  .thread-composer-plugin-chip,
  .thread-composer-thread-chip
) {
  min-height: 30px;
  gap: 6px;
  padding: 0 2px 0 10px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-active);
  color: var(--text-primary);
  font-size: 13px;
}

.thread-composer-shell:is(.is-duet, .is-card) .thread-composer-skill-chip-name {
  color: var(--accent);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 400;
}

.thread-composer-shell:is(.is-duet, .is-card) .thread-composer-skill-chip-name::before {
  content: '/';
}

.thread-composer-shell:is(.is-duet, .is-card) :is(
  .thread-composer-file-chip-remove,
  .thread-composer-skill-chip-remove,
  .thread-composer-plugin-chip-remove,
  .thread-composer-thread-chip-remove
) {
  width: 26px;
  height: 26px;
  margin: 0;
  background: transparent;
  color: var(--text-tertiary);
  font-size: 16px;
}

/*
 * Phones, after Claude Duet. The composer is a single-line pill of "+", the field, the mic and a
 * round Send or Stop while the message fits one line. Once it needs a second line, or carries
 * attachments or chips, it stacks: the field takes the full width above a slim row of buttons.
 * The model chips sit above it. Selectors chain the form's and shell's classes to outrank the
 * global phone rules in style.css.
 */
.thread-composer.is-duet {
  padding-right: 16px;
  padding-bottom: var(--duet-composer-bottom, max(10px, env(safe-area-inset-bottom, 0px)));
  padding-left: 16px;
}

.thread-composer.is-duet > .thread-composer-shell.is-duet {
  margin: 0;
  padding: 4px;
  border: 0;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle), 0 4px 16px rgba(20, 20, 19, 0.05);
}

.thread-composer.is-duet > .thread-composer-shell.is-pill {
  display: flex;
  min-height: 48px;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 2px;
  border-radius: 26px;
}

.thread-composer.is-duet > .thread-composer-shell.is-duet.is-stacked {
  border-radius: var(--radius-card);
}

.thread-composer-shell.is-pill > * {
  min-width: 0;
  flex: 0 0 100%;
}

.thread-composer-shell.is-pill > .thread-composer-controls,
.thread-composer-shell.is-pill .thread-composer-option-strip {
  display: contents;
}

.thread-composer-shell.is-pill .thread-composer-attach {
  order: 1;
  flex: none;
}

.thread-composer-shell.is-pill > .thread-composer-input-wrap {
  position: static;
  order: 2;
  flex: 1 1 0;
}

.thread-composer-shell.is-pill .thread-composer-actions {
  order: 3;
  flex: none;
  gap: 0;
  margin-left: 0;
}

.thread-composer-shell.is-pill > p {
  order: 4;
  padding: 0 14px 8px;
}

/* Stacked: the field on top, then "+" on the left and the mic, Stop and Send on the right. */
.thread-composer-shell.is-duet.is-stacked > .thread-composer-input-wrap {
  position: static;
}

.thread-composer-shell.is-duet.is-stacked > p {
  padding: 0 12px 4px;
}

.thread-composer-shell.is-duet.is-stacked > .thread-composer-controls {
  min-height: 40px;
  margin-top: 0;
  gap: 2px;
}

.thread-composer-shell.is-duet.is-stacked .thread-composer-actions {
  gap: 2px;
}

.thread-composer-shell.is-duet :is(.thread-composer-attach-trigger, .thread-composer-mic, .thread-composer-dictation-cancel) {
  width: 40px;
  height: 40px;
  min-width: 40px;
  min-height: 40px;
  border: 0;
  background-color: transparent;
  box-shadow: none;
  color: var(--text-secondary);
}

.thread-composer-shell.is-duet .thread-composer-attach-trigger {
  color: var(--text-primary);
}

.thread-composer-shell.is-duet :is(.thread-composer-attach-trigger, .thread-composer-mic):active:not(:disabled) {
  background-color: var(--surface-hover);
}

.thread-composer-shell.is-duet .thread-composer-attach-icon {
  width: 24px;
  height: 24px;
  stroke-width: 1.6;
}

.thread-composer-shell.is-duet .thread-composer-mic-icon {
  width: 22px;
  height: 22px;
}

.thread-composer-shell.is-duet .thread-composer-mic.thread-composer-mic--recording {
  padding: 3px;
  background-color: var(--status-danger);
  color: #ffffff;
}

.thread-composer-shell.is-duet .thread-composer-mic.thread-composer-mic--transcribing {
  background-color: transparent;
  color: var(--status-attention);
}

.thread-composer-shell.is-duet :is(.thread-composer-submit, .thread-composer-stop) {
  width: 40px;
  height: 40px;
  padding: 2px;
}

.thread-composer-shell.is-duet .thread-composer-stop.is-quiet {
  padding: 5px;
}

.thread-composer-shell.is-duet .thread-composer-submit-icon {
  width: 20px;
  height: 20px;
}

.thread-composer.is-duet .thread-composer-shell.is-duet .thread-composer-input {
  min-height: 40px;
  padding: 8px 6px;
  border-radius: 0;
  background-color: transparent;
  color: var(--text-primary);
  font-size: max(16px, 1.0625rem);
  line-height: 24px;
}

/* Grows to about 40% of what the keyboard leaves visible, then scrolls inside. */
.thread-composer.is-duet .thread-composer-shell.is-duet.is-stacked .thread-composer-input {
  max-height: calc(var(--layout-viewport-height, 100dvh) * 0.4);
  padding: 10px 12px 4px;
}

.thread-composer-shell.is-duet .thread-composer-input:disabled {
  background-color: transparent;
  color: var(--text-tertiary);
}

.thread-composer-shell.is-duet > :is(
  .thread-composer-response-annotations,
  .thread-composer-attachments,
  .thread-composer-file-chips,
  .thread-composer-skill-chips,
  .thread-composer-plugin-chips,
  .thread-composer-thread-chips,
  .thread-composer-goal-card
) {
  margin: 8px 8px 2px;
}

/* "@" suggestions float over the conversation, as wide as the pill. */
.thread-composer-shell.is-duet .thread-composer-file-mentions {
  bottom: calc(100% + 8px);
  max-height: min(18rem, 40dvh);
  padding: 6px;
  border-radius: 20px;
  box-shadow: 0 0 0 1px var(--border-subtle), var(--shadow-float);
}

.thread-composer-shell.is-duet .thread-composer-file-mention-row {
  min-height: 44px;
  padding: 8px 10px;
  border-radius: 12px;
  font-size: 15px;
}

/*
 * Wide screens, in a channel's or a task's chat: Duet's desktop composer, one row of "+", the field,
 * the mic and Send in a softly rounded box, stacking like the phone's pill once the message needs
 * more room or carries attachments.
 */
.thread-composer-shell.is-calm-desk.is-pill {
  display: flex;
  min-height: 46px;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 2px;
  padding: 3px 5px;
  border-radius: 14px;
}

.thread-composer-shell.is-calm-desk.is-pill .thread-composer-input {
  min-height: 38px;
  padding: 7px 6px;
  overflow: hidden;
}

.thread-composer-shell.is-calm-desk.is-pill .thread-composer-attach-menu {
  bottom: calc(100% + 10px);
}

.thread-composer-attach-item--skills {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
</style>
