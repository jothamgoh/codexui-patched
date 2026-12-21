<template>
  <section ref="conversationRootRef" class="conversation-root" :data-look="look ?? 'session'">
    <p v-if="isLoading && pendingRequests.length === 0" class="conversation-loading">Loading messages…</p>

    <div
      v-else-if="messages.length === 0 && pendingRequests.length === 0 && !liveOverlay && runningTasks.length === 0"
      class="conversation-empty"
    >
      <!-- A started task's details show even when its chat has nothing to show. -->
      <div v-if="$slots.before" class="conversation-before-item is-empty">
        <slot name="before" :brief="null" />
      </div>
      <slot name="empty">No messages in this chat yet.</slot>
    </div>

    <ul v-else ref="conversationListRef" class="conversation-list"
      :style="{ overflowAnchor: userHasScrolledAwayFromBottom ? 'auto' : 'none' }"
      @scroll="onConversationScroll"
      @click="onConversationClick">
      <li
        v-if="isLoadingEarlierMessages || earlierLoadError"
        class="conversation-history-control"
        aria-live="polite"
      >
        <div class="conversation-history-status">
          <span v-if="isLoadingEarlierMessages" class="conversation-history-spinner" aria-hidden="true" />
          <span>{{ isLoadingEarlierMessages ? 'Loading earlier messages…' : 'Couldn’t load earlier messages. Scroll up to retry.' }}</span>
        </div>
      </li>

      <li v-if="$slots.before" class="conversation-item conversation-before-item">
        <slot name="before" :brief="briefMessage" />
      </li>

      <li v-else-if="chatTodo && !briefMarkerId" class="conversation-item todo-origin-item">
        <button type="button" class="todo-origin" data-todo-origin @click="openTask(chatTodo.id)">
          <CircleCheck v-if="chatTodo.completedAtIso" class="todo-origin-icon" aria-hidden="true" />
          <Circle v-else class="todo-origin-icon" aria-hidden="true" />
          <span class="todo-origin-text">Task: {{ chatTodo.text }}</span>
        </button>
      </li>

      <template v-for="(message, messageIndex) in streamMessages" :key="message.id">
        <StreamMark
          v-if="timeLabels.has(message.id) || newDividerRowId === message.id"
          :time="timeLabels.get(message.id) ?? ''"
          :is-new="newDividerRowId === message.id"
        />
        <ConversationItem
          :eager="messageIndex >= streamMessages.length - 20"
          :pinned="isMessagePinned(message)"
          :estimated-height="estimateMessageHeight(message)"
          @resized="onMessageContentResize"
          class="conversation-item"
          :data-role="message.role"
          :data-message-type="message.messageType || ''"
        >
        <div
          class="message-row"
          :data-role="message.role"
          :data-message-type="message.messageType || ''"
          :data-message-id="message.id"
        >
          <div v-if="workRunFor(message)" class="message-stack" data-role="system">
            <WorkLog
              :run="workRunFor(message)!"
              :expanded-keys="expandedWorkKeys"
              :parent-thread-id="activeThreadId"
              :render-markdown="renderReply"
              :look="look ?? 'session'"
              @toggle="toggleWorkSegment"
              @open-steps="workSheetView = { kind: 'steps', title: $event.title, steps: $event.steps }"
              @open-step="workSheetView = { kind: 'step', step: $event }"
              @open-question="openQuestionSheet"
            />
          </div>
          <div v-else-if="message.todoTool" class="message-stack" data-role="system">
            <TodoToolRow
              :call="message.todoTool"
              :todo="todoById.get(message.todoTool.todoId) ?? null"
              @open="openTodoFromRow(message.todoTool.todoId)"
            />
          </div>
          <div v-else-if="message.inboxPost" class="message-stack" data-role="system">
            <InboxPostRow :call="message.inboxPost" @open="openInboxCard" />
          </div>
          <div v-else class="message-stack" :data-role="message.role">
            <DayGreeting
              v-if="chatChannel && greetings.has(message.id)"
              :greeting="greetings.get(message.id)!"
              :icon="chatChannel.icon"
              :color="chatChannel.color"
            />
            <TaskNotificationNote v-if="isTaskNotification(message)" :text="message.text" />
            <ChatMailNote
              v-else-if="taskMailFor(message).length > 0"
              :parts="taskMailFor(message)"
              @open-card="openInboxCard"
            />
            <ScheduledRunNote
              v-else-if="message.id === briefMarkerId && briefTask"
              kind="brief"
              label="Task brief"
              :detail="briefTask.text"
              :text="message.text"
              link-label="Open task"
              @link="openTask(briefTask.id)"
            />
            <QuietLine v-else-if="quietNotes.has(message.id)" :text="quietNotes.get(message.id) ?? ''" />
            <article
              v-else
              class="message-body"
              :data-role="message.role"
            >
              <ul
                v-if="message.images && message.images.length > 0"
                class="message-image-list"
                :data-role="message.role"
              >
                <li v-for="imageUrl in message.images" :key="imageUrl" class="message-image-item">
                  <button class="message-image-button" type="button" @click="openImageModal(imageUrl)">
                    <img class="message-image-preview" :src="toRenderableImageUrl(imageUrl)" alt="Message image preview" loading="lazy" />
                  </button>
                </li>
              </ul>

              <div v-if="message.fileAttachments && message.fileAttachments.length > 0" class="message-file-attachments">
                <span v-for="att in message.fileAttachments" :key="att.path" class="message-file-chip">
                  <span class="message-file-chip-icon">📄</span>
                  <span class="message-file-chip-name" :title="att.path">{{ att.label }}</span>
                </span>
              </div>

              <div v-if="message.threadReferences && message.threadReferences.length > 0" class="message-thread-references">
                <RouterLink
                  v-for="reference in message.threadReferences"
                  :key="reference.id"
                  class="message-thread-reference-chip"
                  :to="{ name: 'thread', params: { threadId: reference.id } }"
                  :title="`Open chat: ${reference.name}`"
                >
                  <MessageSquare class="message-thread-reference-icon" aria-hidden="true" />
                  <span class="message-thread-reference-name">{{ reference.name }}</span>
                </RouterLink>
              </div>

              <details
                v-if="message.responseAnnotations && message.responseAnnotations.length > 0"
                class="message-response-annotations"
              >
                <summary class="message-response-annotations-summary">
                  <MessageSquareQuote class="message-response-annotations-icon" />
                  <span>{{ selectionCountLabel(message.responseAnnotations.length) }}</span>
                </summary>
                <div class="message-response-annotations-list">
                  <blockquote
                    v-for="annotation in message.responseAnnotations"
                    :key="annotation.id"
                    class="message-response-annotation"
                  >
                    <p class="message-response-annotation-quote">{{ annotation.text }}</p>
                    <p v-if="annotation.annotation" class="message-response-annotation-comment">
                      {{ annotation.annotation }}
                    </p>
                  </blockquote>
                </div>
              </details>

              <article v-if="shouldRenderMessageCard(message)" class="message-card" :data-role="message.role">
                <template v-if="message.asyncQuestions?.length">
                  <AsyncQuestionCard v-for="question in message.asyncQuestions" :key="question.id"
                    :question="question" :draft="asyncQuestionDraftFor(question)" :answer="asyncQuestionAnswers.get(question.id)"
                    :thread-id="activeThreadId" :submit="submitQuestionAnswer" />
                </template>
                <SubAgentActivityCard
                  v-else-if="message.subAgentActivity"
                  :activity="message.subAgentActivity"
                  :parent-thread-id="activeThreadId"
                />
                <AskedQuestionsCard v-else-if="message.askedQuestions" :data="message.askedQuestions" />
                <ReviewChangesCard
                  v-else-if="message.messageType === 'turnDiff' && message.reviewChanges && message.turnId"
                  :ref="(card) => registerReviewCard(message.id, card)"
                  :changes="message.reviewChanges"
                  :thread-id="activeThreadId"
                  :turn-id="message.turnId"
                  :disabled="isTurnInProgress === true"
                />
                <article
                  v-else-if="message.messageType === 'commandExecution' && message.commandExecution"
                  class="command-card"
                  aria-live="polite"
                >
                  <button
                    type="button"
                    class="cmd-row"
                    :class="[commandStatusClass(message), { 'cmd-expanded': isCommandExpanded(message) }]"
                    @click="toggleCommandExpand(message)"
                  >
                    <span class="cmd-chevron" :class="{ 'cmd-chevron-open': isCommandExpanded(message) }">▶</span>
                    <code class="cmd-label">{{ message.commandExecution.command || '(command)' }}</code>
                    <span class="cmd-status">{{ commandStatusLabel(message) }}</span>
                  </button>
                  <div
                    class="cmd-output-wrap"
                    :class="{ 'cmd-output-visible': isCommandExpanded(message), 'cmd-output-collapsing': isCommandCollapsing(message) }"
                  >
                    <div class="cmd-output-inner">
                      <pre class="cmd-output">{{ message.commandExecution.aggregatedOutput || '(no output)' }}</pre>
                    </div>
                  </div>
                </article>
                <div v-else-if="message.messageType === 'worked'" class="worked-separator-wrap" aria-live="polite">
                  <div class="worked-separator">
                    <span class="worked-separator-line" aria-hidden="true" />
                    <p class="worked-separator-text">{{ message.text }}</p>
                    <span class="worked-separator-line" aria-hidden="true" />
                  </div>
                </div>
                <template v-else>
                  <McpAppResult
                    v-if="message.mcpApp"
                    :result="message.mcpApp"
                    :thread-id="activeThreadId"
                  />
                  <div
                    v-else-if="isToolSummaryMessage(message) && message.toolCall"
                    class="tool-call-row"
                    :class="[toolCallStatusClass(message), toolCallToneClass(message)]"
                  >
                    <span class="tool-call-dot" aria-hidden="true" />
                    <span class="tool-call-label">{{ message.toolCall.label }}</span>
                    <span
                      v-if="message.toolCall.detail || message.toolCall.progress"
                      class="tool-call-meta"
                    >
                      <span v-if="message.toolCall.detail" class="tool-call-detail">{{ message.toolCall.detail }}</span>
                      <span v-if="message.toolCall.progress" class="tool-call-progress">{{ message.toolCall.progress }}</span>
                    </span>
                    <span class="tool-call-status">{{ toolCallStatusLabel(message) }}</span>
                    <p v-if="message.toolCall.description" class="tool-call-description">
                      {{ message.toolCall.description }}
                    </p>
                  </div>
                  <p
                    v-else-if="isToolSummaryMessage(message) && message.text.length > 0"
                    class="message-tool-summary"
                    :class="{ 'message-tool-summary--active': isToolSummaryInProgress(message) }"
                  >
                    {{ message.text }}
                  </p>
                  <div
                    v-else-if="message.text.length > 0 && message.role === 'assistant'"
                    class="message-markdown-content prose prose-slate prose-sm max-w-none"
                    data-response-selection-surface
                    :data-response-message-id="message.id"
                    v-html="renderReply(message.text)"
                    @pointerdown="onResponseSelectionPointerDown($event)"
                    @pointerup="onResponseSelectionPointerUp($event, message)"
                    @keyup="onResponseSelectionKeyUp($event, message)"
                  />
                  <InboxReplyNote
                    v-else-if="inboxRepliesFor(message).length > 0"
                    :replies="inboxRepliesFor(message)"
                    @open="openInboxCard"
                  />
                  <div
                    v-else-if="message.text.length > 0"
                    class="message-markdown-content prose prose-slate prose-sm max-w-none"
                    v-html="renderReply(message.text)"
                  />
                  <details v-if="shouldRenderDetailsPayload(message)" class="message-raw-details">
                    <summary class="message-raw-summary">{{ detailsSummaryLabel(message) }}</summary>
                    <pre class="message-raw-payload">{{ message.rawPayload }}</pre>
                  </details>
                </template>
              </article>
              <p
                v-if="messageDeliveryState(message)"
                class="message-delivery-status"
                :data-state="messageDeliveryState(message)"
                aria-live="polite"
              >
                <span class="message-delivery-dot" aria-hidden="true" />
                <span>{{ messageDeliveryLabel(message) }}</span>
              </p>
            </article>

            <div v-if="madeCards.get(message.id)" class="made-cards">
              <MadeFileCard
                v-for="item in madeCards.get(message.id)"
                :key="item.id"
                :item="item"
                :thread-id="activeThreadId"
                @open="filePreview = { threadId: activeThreadId, item: $event }"
              />
            </div>
            <QuickReplies
              v-if="replyChoices && replyChoices.messageId === message.id"
              class="reply-choices"
              asked-above
              :question="replyChoices.question"
              :options="replyChoices.options"
              :allow-other="false"
              :sending="replyChoiceState.sending"
              :error="replyChoiceState.error"
              @answer="answerReplyChoice"
            />
            <!-- A desktop's hover ⋯; on a touch screen a tap on the message opens the same actions. -->
            <div v-if="desktopPointer && hasMessageActions(message)" class="message-actions" :data-role="message.role">
              <MessageActionsButton
                :actions="messageMenu.actionsFor(message)"
                :sheet="isMobile"
                :align="message.role === 'user' ? 'end' : 'start'"
                @open-sheet="messageMenu.menuMessage.value = message"
                @action="messageMenu.run(message, $event)"
              />
            </div>
          </div>
        </div>
        </ConversationItem>
      </template>
      <li v-if="liveOverlay && pendingRequests.length === 0" class="conversation-item conversation-item-overlay" data-role="assistant">
        <div class="message-row" data-role="assistant">
          <div class="message-stack" data-role="assistant">
            <article class="live-overlay-inline" aria-live="polite">
              <ActivityPill :label="activityPillLabel" :background="liveOverlay.background" />
              <PlanPill
                v-if="planPill"
                :label="planPill.label"
                :done="planPill.done"
                :total="planPill.total"
                @open="openChatDetails(activeThreadId)"
              />
              <details
                v-if="liveOverlay.reasoningText"
                class="live-overlay-reasoning-details"
              >
                <summary class="live-overlay-reasoning-summary">
                  <span class="live-overlay-reasoning-title">Reasoning</span>
                  <span class="live-overlay-reasoning-preview">{{ compactReasoningPreview(liveOverlay.reasoningText) }}</span>
                </summary>
                <p class="live-overlay-reasoning">
                  {{ liveOverlay.reasoningText }}
                </p>
              </details>
              <p v-if="liveOverlay.errorText" class="live-overlay-error">{{ plainErrorText(liveOverlay.errorText) }}</p>
            </article>
          </div>
        </div>
      </li>
      <li v-if="unplacedApprovalRun" class="conversation-item" data-role="system">
        <div class="message-row"><div class="message-stack">
          <WorkLog
            :run="unplacedApprovalRun"
            :expanded-keys="expandedWorkKeys"
            :parent-thread-id="activeThreadId"
            :render-markdown="renderReply"
          />
        </div></div>
      </li>
      <li
        v-for="request in otherPendingRequests"
        :key="`server-request:${request.id}`"
        class="conversation-item conversation-item-request"
        :class="{ 'conversation-item-request-first': request.id === otherPendingRequests[0]?.id }"
      >
        <div class="message-row">
          <div class="message-stack">
            <ApprovalCard
              v-if="isApprovalRequest(request)"
              :request="request"
              :agent-name="agentNameForThreadId(request.threadId)"
              :command="requestCommand(request)"
              :description="requestCommandDescription(request)"
              @respond="onRespondApproval(request.id, $event)"
            />
            <article v-else class="request-card" :aria-label="requestTitle(request)" :aria-busy="request.replyState === 'sending'">
              <p class="request-title">{{ requestTitle(request) }}</p>
              <p class="request-meta">{{ request.replyState === 'sending' ? 'Sending your decision…' : 'Waiting for your decision' }} · {{ formatIsoTime(request.receivedAtIso) }}</p>
              <pre v-if="requestCommand(request)" class="request-command"><code>{{ requestCommand(request) }}</code></pre>
              <p v-if="requestPath(request)" class="request-meta">{{ requestPath(request) }}</p>

              <p v-if="readRequestReason(request)" class="request-reason">{{ readRequestReason(request) }}</p>
              <p v-if="request.replyError" class="request-reason" role="alert">{{ request.replyError }}</p>
              <fieldset class="request-decisions" :disabled="request.replyState === 'sending'">

              <section v-if="request.method === 'item/commandExecution/requestApproval'" class="request-actions">
                <button type="button" class="request-button request-button-primary" v-if="requestAllowsDecision(request, 'accept')" @click="onRespondApproval(request.id, 'accept')">Allow once</button>
                <button type="button" class="request-button" v-if="requestAllowsDecision(request, 'acceptForSession')" @click="onRespondApproval(request.id, 'acceptForSession')">Allow for this chat</button>
                <button type="button" class="request-button" v-if="requestAllowsDecision(request, 'decline')" @click="onRespondApproval(request.id, 'decline')">Decline</button>
                <button type="button" class="request-button" v-if="requestAllowsDecision(request, 'cancel')" @click="onRespondApproval(request.id, 'cancel')">Cancel</button>
              </section>

              <section v-else-if="request.method === 'item/fileChange/requestApproval' || request.method === 'item/permissions/requestApproval'" class="request-actions">
                <button type="button" class="request-button request-button-primary" v-if="requestAllowsDecision(request, 'accept')" @click="onRespondApproval(request.id, 'accept')">Allow once</button>
                <button type="button" class="request-button" v-if="requestAllowsDecision(request, 'acceptForSession')" @click="onRespondApproval(request.id, 'acceptForSession')">Allow for this chat</button>
                <button type="button" class="request-button" v-if="requestAllowsDecision(request, 'decline')" @click="onRespondApproval(request.id, 'decline')">Decline</button>
                <button type="button" class="request-button" v-if="requestAllowsDecision(request, 'cancel')" @click="onRespondApproval(request.id, 'cancel')">Cancel</button>
              </section>

              <section v-else-if="request.method === 'item/tool/call'" class="request-actions">
                <button type="button" class="request-button request-button-primary" @click="onRespondToolCallFailure(request.id)">Fail the tool call</button>
                <button type="button" class="request-button" @click="onRespondToolCallSuccess(request.id)">Answer with nothing</button>
              </section>

              <section v-else class="request-actions">
                <button type="button" class="request-button request-button-primary" @click="onRespondEmptyResult(request.id)">Answer with nothing</button>
                <button type="button" class="request-button" @click="onRejectUnknownRequest(request.id)">Refuse</button>
              </section>
              </fieldset>
            </article>
          </div>
        </div>
      </li>
      <li v-for="request in userInputRequests" :key="`question:${request.threadId}:${request.id}`" class="conversation-item conversation-item-request"
        :class="{ 'conversation-item-request-first': otherPendingRequests.length === 0 && request.id === userInputRequests[0]?.id }">
        <div class="message-row"><div class="message-stack">
          <QuickReplies
            v-if="requestQuickReplies(request)"
            :question="requestQuickReplies(request)!.text"
            :options="requestQuickReplies(request)!.options"
            :allow-other="requestQuickReplies(request)!.allowOther"
            :sending="request.replyState === 'sending'"
            :error="request.replyError ?? ''"
            :note="waitNoteFor(request)"
            @answer="answerRequestQuickly(request, $event)"
          />
          <RequestUserInputCard v-else :request="request" :draft="questionDraftFor(request)" @respond="emit('respondServerRequest', $event)" />
        </div></div>
      </li>
      <li v-for="message in pendingAsyncQuestionMessages" :key="`async-question:${message.id}`" class="conversation-item conversation-item-request">
        <div class="message-row"><div class="message-stack">
          <QuickReplies
            v-if="asyncQuickReplies(message)"
            :question="asyncQuickReplies(message)!.text"
            :options="asyncQuickReplies(message)!.options"
            :allow-other="true"
            :sending="asyncQuestionDraftFor(message.asyncQuestions![0]!).sending"
            :error="asyncQuestionDraftFor(message.asyncQuestions![0]!).error"
            note="Codex can keep working while you decide."
            @answer="answerAsyncQuestion(message.asyncQuestions![0]!, $event)"
          />
          <template v-else>
            <AsyncQuestionCard v-for="question in message.asyncQuestions" :key="question.id"
              :question="question" :draft="asyncQuestionDraftFor(question)" :answer="asyncQuestionAnswers.get(question.id)"
              :thread-id="activeThreadId" :submit="submitQuestionAnswer" />
          </template>
        </div></div>
      </li>
      <li v-for="task in runningTasks" :key="`task-live:${task.key}`" class="conversation-item task-live-item" data-role="system">
        <div class="message-row"><div class="message-stack">
          <TaskLiveRow :row="task" @open="task.todo && openTask(task.todo.item.id)" />
        </div></div>
      </li>
      <li ref="bottomAnchorRef" class="conversation-bottom-anchor" />
    </ul>
    <!-- A started task pins what its chat waits on above its reply bar (pinRequestsTo), answered in place. -->
    <Teleport v-if="pinRequestsTo" :to="pinRequestsTo" defer>
      <section v-if="pinnedRequests.length > 0" class="pinned-requests" aria-label="Waiting for you" data-pinned-requests>
        <div v-for="request in pinnedRequests" :key="pinKey(request)" class="pinned-request">
          <!-- One shows in full, the oldest unless another was picked; the rest wait as a line each. -->
          <button
            v-if="pinKey(request) !== openPinKey"
            type="button"
            class="pinned-request-line"
            :aria-label="`${pinnedKind(request)}: ${pinnedTitle(request)}. Show it.`"
            data-pinned-line
            @click="pickedPinKey = pinKey(request)"
          >
            <span class="pinned-request-kind">{{ pinnedKind(request) }}</span>
            <span class="pinned-request-title">{{ pinnedTitle(request) }}</span>
            <IconTablerChevronDown class="pinned-request-chevron" aria-hidden="true" />
          </button>
          <ApprovalCard
            v-else-if="isApprovalRequest(request)"
            :request="request"
            :agent-name="agentNameForThreadId(request.threadId)"
            :command="requestCommand(request)"
            :description="requestCommandDescription(request)"
            @respond="onRespondApproval(request.id, $event)"
          />
          <section v-else-if="requestQuickReplies(request)" class="pinned-question" :aria-label="`Needs input: ${requestQuickReplies(request)!.text}`">
            <p class="pinned-question-kind">Needs input</p>
            <QuickReplies
              :question="requestQuickReplies(request)!.text"
              :options="requestQuickReplies(request)!.options"
              :allow-other="requestQuickReplies(request)!.allowOther"
              :sending="request.replyState === 'sending'"
              :error="request.replyError ?? ''"
              :note="waitNoteFor(request)"
              @answer="answerRequestQuickly(request, $event)"
            />
          </section>
          <RequestUserInputCard v-else :request="request" :draft="questionDraftFor(request)" @respond="emit('respondServerRequest', $event)" />
        </div>
      </section>
    </Teleport>
    <!-- Duet's chip under the header: what the chat is doing, while its own pill is scrolled away. -->
    <Transition name="status-chip">
      <p v-if="statusChipLabel" class="conversation-status-chip" data-status-chip role="status">{{ statusChipLabel }}</p>
    </Transition>
    <!-- Duet's ↓: back to the bottom, with an orange dot while something new is below. -->
    <Transition name="scroll-bottom-button">
      <button
        v-if="showJumpButton"
        class="scroll-bottom-button"
        type="button"
        data-jump-button
        :data-news="jumpHasNews || undefined"
        :aria-label="jumpLabel"
        :title="jumpLabel"
        @click="onJumpButtonClick"
      >
        <IconTablerChevronDown class="scroll-bottom-button-icon" />
        <span v-if="jumpHasNews" class="scroll-bottom-button-dot" aria-hidden="true" />
      </button>
    </Transition>

    <WorkLogSheet :view="workSheetView" @close="workSheetView = null" />

    <ChatDetailsSheet
      v-if="detailsOpen"
      :open="detailsOpen"
      :thread-id="activeThreadId"
      :messages="sourceMessages"
      :turn-times="turnTimes"
      :plan="chatPlan"
      :live-turn-id="liveTurnId"
      :running="isTurnInProgress === true"
      :context="openChat"
      :model-options="modelOptions ?? []"
      :agent-name="agentName"
      :todo-text="chatTodo?.text ?? ''"
      :todo-updates="chatTodo?.updates ?? []"
      :sheet="isMobile"
      @close="closeChatDetails()"
      @open-file="openReviewForFile"
    />

    <CodeBlockSheet :block="expandedCode" @close="expandedCode = null" />

    <FilePreviewSheet :file="filePreview" @close="filePreview = null" />

    <InboxImageViewer :image="replyImage" @close="replyImage = null" />

    <MessageMenuSheet
      :open="messageMenu.menuMessage.value !== null"
      :preview="messageMenuPreview"
      :actions="messageMenu.menuMessage.value ? messageMenu.actionsFor(messageMenu.menuMessage.value) : []"
      @update:open="(open) => { if (!open) messageMenu.menuMessage.value = null }"
      @action="messageMenu.onSheetAction"
    />

    <Transition name="copy-notice">
      <p v-if="messageMenu.copyNotice.value" class="copy-notice" role="status">{{ messageMenu.copyNotice.value }}</p>
    </Transition>

    <ConfirmSheet
      :open="rollbackCandidate !== null"
      title="Roll back to here?"
      :body="rollbackConfirmBody"
      confirm-label="Roll back"
      destructive
      @update:open="onRollbackConfirmOpenChange"
      @confirm="confirmRollback"
    />

    <DialogRoot :open="forkDialogMessage !== null" @update:open="onForkDialogOpenChange">
      <DialogPortal>
        <DialogOverlay class="continue-chat-dialog-overlay" />
        <DialogContent class="continue-chat-dialog" aria-describedby="continue-chat-description">
          <div class="continue-chat-dialog-header">
            <DialogTitle class="continue-chat-dialog-title">Continue in a new chat</DialogTitle>
            <DialogDescription id="continue-chat-description" class="continue-chat-dialog-description">
              Choose whether the new chat shares these files or works in a Git checkout of its own.
            </DialogDescription>
          </div>

          <div class="continue-chat-options">
            <Button
              class="continue-chat-option"
              variant="ghost"
              type="button"
              :disabled="isForkingThread"
              @click="submitFork('workspace')"
            >
              <IconTablerGitFork class="continue-chat-option-icon" />
              <span class="continue-chat-option-copy">
                <span class="continue-chat-option-label">
                  {{ threadHasWorktree ? 'Use this worktree' : 'Use this folder' }}
                </span>
                <span class="continue-chat-option-description">
                  {{ threadHasWorktree
                    ? 'Carry on from this reply in the same worktree'
                    : 'Carry on from this reply in a new chat, in the same folder' }}
                </span>
              </span>
            </Button>

            <Button
              class="continue-chat-option"
              variant="ghost"
              type="button"
              :disabled="isForkingThread || !threadCwd"
              @click="submitFork('worktree')"
            >
              <IconTablerGitFork class="continue-chat-option-icon" />
              <span class="continue-chat-option-copy">
                <span class="continue-chat-option-label">Use a new worktree</span>
                <span class="continue-chat-option-description">Carry on from this reply in a new Git worktree of its own</span>
              </span>
            </Button>
          </div>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>

    <Popover
      :open="capturedResponseSelection !== null && responseAnnotationEditor === null && !useDockedResponseSelectionActions"
      @update:open="onResponseSelectionPopoverOpenChange"
    >
      <PopoverAnchor :reference="responseSelectionAnchor" />
      <PopoverContent
        class="response-selection-toolbar"
        data-response-selection-actions
        data-response-selection-mode="desktop"
        align="center"
        side="top"
        :side-offset="7"
        @open-auto-focus="preventPopoverAutoFocus"
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="response-selection-toolbar-button"
          data-response-selection-add
          @pointerdown.prevent.stop="snapshotResponseSelectionForAnnotationEditor"
          @click="openResponseAnnotationEditor"
        >
          <MessageSquarePlus />
          <span>Add to chat</span>
        </Button>
        <Button
          v-if="isResponseAnnotationDictationSupported"
          type="button"
          variant="ghost"
          size="sm"
          class="response-selection-toolbar-button"
          data-response-selection-speak
          @pointerdown.prevent.stop="snapshotResponseSelectionForAnnotationEditor"
          @click="speakResponseAnnotation"
        >
          <IconTablerMicrophone aria-hidden="true" />
          <span>Speak</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="response-selection-toolbar-dismiss"
          data-response-selection-dismiss
          aria-label="Cancel text selection"
          title="Cancel"
          @pointerdown.prevent.stop
          @click="dismissResponseSelection"
        >
          <IconTablerX aria-hidden="true" />
        </Button>
      </PopoverContent>
    </Popover>

    <Transition name="response-selection-dock">
      <div
        v-if="capturedResponseSelection !== null && responseAnnotationEditor === null && useDockedResponseSelectionActions"
        class="response-selection-dock"
        data-response-selection-actions
        data-response-selection-mode="mobile"
        role="toolbar"
        aria-label="Actions for the selected text"
        @pointerdown.stop
      >
        <span v-if="!isResponseAnnotationDictationSupported" class="response-selection-dock-label">
          <MessageSquarePlus aria-hidden="true" />
          <span>Text selected</span>
        </span>
        <Button
          v-else
          type="button"
          variant="outline"
          size="sm"
          class="response-selection-dock-speak"
          data-response-selection-speak
          @pointerdown.prevent.stop="snapshotResponseSelectionForAnnotationEditor"
          @click="speakResponseAnnotation"
        >
          <IconTablerMicrophone aria-hidden="true" />
          Speak
        </Button>
        <Button
          type="button"
          size="sm"
          class="response-selection-dock-add"
          data-response-selection-add
          @pointerdown.prevent.stop="snapshotResponseSelectionForAnnotationEditor"
          @click="openResponseAnnotationEditor"
        >
          Add to chat
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="response-selection-dock-dismiss"
          data-response-selection-dismiss
          aria-label="Cancel text selection"
          title="Cancel"
          @pointerdown.prevent.stop
          @click="dismissResponseSelection"
        >
          <IconTablerX aria-hidden="true" />
        </Button>
      </div>
    </Transition>

    <Popover :open="responseAnnotationEditor !== null" @update:open="onResponseAnnotationPopoverOpenChange">
      <PopoverAnchor :reference="responseAnnotationAnchor" />
      <PopoverContent
        class="response-annotation-popover"
        :class="{ 'response-annotation-popover--compact': useDockedResponseSelectionActions }"
        data-response-annotation-editor
        align="center"
        :side="useDockedResponseSelectionActions ? 'top' : 'bottom'"
        :side-offset="8"
        :collision-padding="8"
        :update-position-strategy="responseAnnotationPositionUpdateStrategy(useDockedResponseSelectionActions)"
        @open-auto-focus="onResponseAnnotationOpenAutoFocus"
      >
        <form class="response-annotation-form" @submit.prevent="addResponseAnnotationToComposer">
          <p class="response-annotation-heading">
            {{ editingResponseAnnotationId ? 'Edit comment' : 'Add to chat' }}
          </p>
          <p class="response-annotation-quote">“{{ responseAnnotationEditor?.text }}”</p>
          <Textarea
            v-model="responseAnnotationDraft"
            aria-label="Note"
            class="response-annotation-input"
            :placeholder="responseAnnotationDictationState === 'recording' ? 'Your words appear here when you stop.' : 'Add an optional comment…'"
            @keydown="onResponseAnnotationInputKeydown"
          />
          <div
            v-if="isStartingResponseAnnotationDictation || responseAnnotationDictationState !== 'idle'"
            class="response-annotation-voice"
            :class="{ 'is-recording': responseAnnotationDictationState === 'recording' }"
            role="status"
            aria-live="polite"
          >
            <template v-if="responseAnnotationDictationState === 'recording'">
              <span class="response-annotation-voice-dot" aria-hidden="true" />
              <span class="response-annotation-voice-text">Listening <span class="response-annotation-voice-time">{{ responseAnnotationRecordingTime }}</span></span>
              <span class="response-annotation-voice-level" aria-hidden="true">
                <span v-for="(bar, index) in responseAnnotationLevelBars" :key="index" :style="{ transform: `scaleY(${bar})` }" />
              </span>
              <Button type="button" variant="outline" size="sm" class="response-annotation-voice-stop" @click="stopResponseAnnotationRecording">
                <span class="response-annotation-stop-icon" aria-hidden="true" />
                Stop
              </Button>
            </template>
            <template v-else>
              <span class="response-annotation-mic-spinner" aria-hidden="true" />
              <span class="response-annotation-voice-text">
                {{ isStartingResponseAnnotationDictation ? 'Opening microphone…' : isAddingAfterDictation ? 'Transcribing, then adding…' : 'Transcribing…' }}
              </span>
            </template>
          </div>
          <p v-else-if="responseAnnotationDictationStatus" class="response-dictation-status" role="status">
            {{ responseAnnotationDictationStatus }}
            <button v-if="canRetryResponseAnnotationDictation" type="button" class="underline" @click="retryResponseAnnotationTranscription">Retry transcription</button>
          </p>
          <div class="response-annotation-actions">
            <div class="response-annotation-actions-leading">
              <Button
                v-if="isResponseAnnotationDictationSupported && responseAnnotationDictationState === 'idle'"
                type="button"
                variant="outline"
                size="sm"
                class="response-annotation-mic"
                :disabled="isStartingResponseAnnotationDictation"
                @click="toggleResponseAnnotationDictation"
              >
                <IconTablerMicrophone class="response-annotation-mic-icon" aria-hidden="true" />
                {{ responseAnnotationDraft.trim() ? 'Speak more' : 'Speak' }}
              </Button>
              <Button
                v-if="editingResponseAnnotationId"
                type="button"
                variant="ghost"
                size="sm"
                class="response-annotation-delete"
                @click="deleteEditingResponseAnnotation"
              >
                Delete
              </Button>
            </div>
            <div class="response-annotation-actions-trailing">
              <Button type="button" variant="ghost" size="sm" @click="closeResponseAnnotationEditor">
                Cancel
              </Button>
              <Button type="submit" size="sm" :disabled="isStartingResponseAnnotationDictation || isAddingAfterDictation">
                {{ isAddingAfterDictation ? 'Adding…' : editingResponseAnnotationId ? 'Save' : 'Add' }}
              </Button>
            </div>
          </div>
        </form>
      </PopoverContent>
    </Popover>

    <Teleport to="body">
      <div v-if="responseAnnotationMarkers.length > 0" class="response-annotation-marker-layer">
        <button
          v-for="marker in responseAnnotationMarkers"
          :key="marker.id"
          type="button"
          class="response-annotation-marker"
          :class="{
            'is-selected': editingResponseAnnotationId === marker.id || hoveredResponseAnnotationId === marker.id,
          }"
          :style="responseAnnotationMarkerStyle(marker)"
          :aria-label="`Comment ${marker.label}`"
          :aria-describedby="marker.annotation.annotation?.trim() ? `response-annotation-preview-${marker.id}` : undefined"
          :data-response-text-annotation-id="marker.id"
          @pointerdown.stop
          @click="openResponseAnnotationMarker(marker.id)"
          @mouseenter="hoveredResponseAnnotationId = marker.id"
          @mouseleave="hoveredResponseAnnotationId = null"
          @focus="hoveredResponseAnnotationId = marker.id"
          @blur="hoveredResponseAnnotationId = null"
        >
          <svg
            class="response-annotation-marker-shape"
            viewBox="0 0 26 25"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M12.6504 0.824799C6.21496 0.824799 0.825466 5.77554 0.825195 12.0885C0.825245 14.2375 1.46183 16.2421 2.55176 17.943L2.02148 20.235L1.99316 20.3756C1.77603 21.655 2.78945 22.7791 4.02832 22.7691L4.0791 22.8209L4.53418 22.7047L7.12305 22.0426C8.77593 22.8778 10.6577 23.3531 12.6504 23.3531C19.086 23.3531 24.4754 18.4014 24.4756 12.0885C24.4753 5.77554 19.0858 0.824799 12.6504 0.824799Z"
              fill="currentColor"
              stroke="white"
              stroke-width="1.65"
            />
          </svg>
          <span class="response-annotation-marker-label" aria-hidden="true">{{ marker.label }}</span>
        </button>

        <div
          v-if="responseAnnotationMarkerPreview"
          :id="`response-annotation-preview-${responseAnnotationMarkerPreview.id}`"
          class="response-annotation-marker-preview"
          :style="responseAnnotationMarkerPreviewStyle(responseAnnotationMarkerPreview)"
          role="tooltip"
        >
          {{ responseAnnotationMarkerPreview.annotation.annotation }}
        </div>
      </div>
    </Teleport>

    <div v-if="modalImageUrl.length > 0" class="image-modal-backdrop" @click="closeImageModal">
      <div class="image-modal-content" @click.stop>
        <button class="image-modal-close" type="button" aria-label="Close image preview" @click="closeImageModal">
          <IconTablerX class="icon-svg" />
        </button>
        <img class="image-modal-image" :src="modalImageUrl" alt="Expanded message image" />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import ConversationItem from './ConversationItem.vue'
import SubAgentActivityCard from './SubAgentActivityCard.vue'
import RequestUserInputCard from './RequestUserInputCard.vue'
import AskedQuestionsCard from './AskedQuestionsCard.vue'
import AsyncQuestionCard from './AsyncQuestionCard.vue'
import {
  encodeAsyncQuestionReply, readAsyncQuestionReplies, readRequestQuestions, requestWaitNote,
  type AsyncQuestion, type AsyncQuestionDraft,
} from '../../api/requestUserInput'
import type { RequestQuestionDraft } from '../../api/requestUserInput'
import { Circle, CircleCheck, MessageSquare, MessageSquarePlus, MessageSquareQuote } from '@lucide/vue'
import { RouterLink, useRouter } from 'vue-router'
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import type {
  ResponseTextAnnotation,
  ThreadScrollState,
  UiLiveOverlay,
  UiMessage,
  UiServerRequest,
} from '../../types/codex'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { useDictation } from '../../composables/useDictation'
import { useComposerDraftStore } from '../../stores/composerDrafts'
import {
  didScrollAwayFromConversationBottom,
  shouldFollowConversationBottom,
  shouldForceThreadOpenToBottom,
} from '../../utils/threadScroll'
import type { ConversationScrollMetrics } from '../../utils/threadScroll'
import {
  normalizeResponseSelectionPointerType,
  responseAnnotationPositionUpdateStrategy,
  responseSelectionPointerDownAction,
  responseSelectionSettleDelay,
  shouldCaptureResponseSelectionAfterPointerUp,
  shouldRetainResponseSelectionAfterCollapse,
  shouldUseDockedResponseSelectionActions,
} from '../../utils/responseSelection'
import type { ResponseSelectionPointerType } from '../../utils/responseSelection'
import IconTablerX from '../icons/IconTablerX.vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'
import IconTablerMicrophone from '../icons/IconTablerMicrophone.vue'
import IconTablerGitFork from '../icons/IconTablerGitFork.vue'
import McpAppResult from './McpAppResult.vue'
import ReviewChangesCard from './ReviewChangesCard.vue'
import ConfirmSheet from './chat/ConfirmSheet.vue'
import WorkLog from './chat/WorkLog.vue'
import ActivityPill from './chat/ActivityPill.vue'
import ApprovalCard from './chat/ApprovalCard.vue'
import QuickReplies from './chat/QuickReplies.vue'
import CodeBlockSheet from './chat/CodeBlockSheet.vue'
import { handleCodeBlockClick, type CodeBlockContent } from './chat/markdownBlocks'
import { clearChatMarkdownCache, renderChatMarkdown as renderMarkdown, toRenderableImageUrl } from './chat/chatMarkdown'
import { quickRepliesForAsync, quickRepliesForRequest } from './chat/quickReplies'
import { isApprovalRequest, placeRequests, QUESTION_METHOD } from './chat/pinnedRequests'
import { latestMessageRequest } from './chat/latestMessage'
import { replyOptions } from './chat/replyOptions'
import MadeFileCard from './chat/MadeFileCard.vue'
import DayGreeting from './chat/DayGreeting.vue'
import { checkInGreetings } from './chat/dayGreeting'
import { useChannels } from '../../composables/useChannels'
import FilePreviewSheet, { type FilePreview } from './chat/FilePreviewSheet.vue'
import InboxImageViewer from './inbox/InboxImageViewer.vue'
import { changesShownAsMade, madeCardsByMessage, madeItemForPath } from './chat/madeFiles'
import ScheduledRunNote from './chat/ScheduledRunNote.vue'
import { taskBriefView } from './chat/taskBrief'
import { fileLinkFromClick } from './chat/appLinks'
import { fetchChatMade } from '../../api/madeFiles'
import type { MadeItem } from '../../types/made'
import { agentNameForThreadId } from '../../utils/chatProvider'
import { plainErrorText } from '../../utils/plainErrors'
import MessageMenuSheet from './chat/MessageMenuSheet.vue'
import { replyQuote, useMessageMenu } from './chat/useMessageMenu'
import MessageActionsButton from './chat/MessageActionsButton.vue'
import { useMessageTap } from './chat/useMessageTap'
import TaskNotificationNote from './chat/TaskNotificationNote.vue'
import TaskLiveRow from './chat/TaskLiveRow.vue'
import ChatMailNote from './chat/ChatMailNote.vue'
import StreamMark from './chat/StreamMark.vue'
import QuietLine from './chat/QuietLine.vue'
import PlanPill from './chat/PlanPill.vue'
import ChatDetailsSheet from './chat/ChatDetailsSheet.vue'
import type { AvailableModel } from '../../api/codexGateway'
import TodoToolRow from './chat/TodoToolRow.vue'
import InboxPostRow from './chat/InboxPostRow.vue'
import InboxReplyNote from './chat/InboxReplyNote.vue'
import { useInboxCards } from '../../composables/useInboxCards'
import { parseChatMail, type ChatMailPart } from '../../utils/chatMail'
import { formatWhen } from '../../utils/relativeTime'
import { quietNotesFor } from '../../utils/continueNotes'
import type { InboxReply } from '../../utils/inbox'
import { useChatTodos } from './chat/useChatTodos'
import { withTaskLinkStates } from './chat/appLinks'
import { useTaskPage } from '../../composables/useTaskPage'
import { useTaskStates } from '../../composables/useTaskStates'
import { todoLinkState } from '../../utils/inboxTasks'
import type { ChangedFile } from './chat/chatDetails'
import { firstNewRowId, timeLabelsByRowId, turnTimesFrom } from './chat/streamMarks'
import { claudePlanFromMessages, codexPlan, isPlanCurrent, planPillLabel, planProgress } from './chat/plan'
import { useChatDetailsSheet } from '../../composables/useChatDetailsSheet'
import WorkLogSheet, { type WorkLogSheetView } from './chat/WorkLogSheet.vue'
import {
  WORK_LOG_MESSAGE_TYPE, buildFoldedConversation, foldChangesIntoWorkLog, liveActivityLabel, withoutSilentNoteReplies, workLogShows,
  type AnsweredApproval, type ApprovalDecision, type WorkRun,
} from './chat/workLog'
import { useMobile } from '../../composables/useMobile'
import { OPEN_CHAT_CONTEXT_KEY, THREAD_MESSAGES_KEY } from '../../utils/conversationMessages'

const LIVE_REASONING_PREVIEW_MAX_CHARS = 180

type CapturedResponseSelection = {
  messageId: string
  text: string
  range: Range
  rect: DOMRect
}

type ResponseAnnotationMarker = {
  id: string
  label: number
  left: number
  top: number
  annotation: ResponseTextAnnotation
}

function compactReasoningPreview(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= LIVE_REASONING_PREVIEW_MAX_CHARS) return normalized
  return `${normalized.slice(0, LIVE_REASONING_PREVIEW_MAX_CHARS).trimEnd()}…`
}

function shouldRenderMessageCard(message: UiMessage): boolean {
  if (message.messageType === 'commandExecution' && message.commandExecution) return true
  return Boolean(message.asyncQuestions?.length) || Boolean(message.subAgentActivity) || Boolean(message.askedQuestions) || Boolean(message.reviewChanges) || Boolean(message.mcpApp) || Boolean(message.toolCall) || message.text.length > 0 || shouldRenderDetailsPayload(message)
}

function messageDeliveryState(message: UiMessage): 'pending' | 'sent' | 'failed' | '' {
  if (message.messageType === 'userMessage.steering') return 'pending'
  if (message.messageType === 'userMessage.steered') return 'sent'
  if (message.messageType === 'userMessage.failed') return 'failed'
  return ''
}

function messageDeliveryLabel(message: UiMessage): string {
  const state = messageDeliveryState(message)
  if (state === 'pending') return 'Sending while it replies…'
  if (state === 'sent') return 'Sent while it was replying'
  if (state === 'failed') return 'Couldn’t send'
  return ''
}

function shouldDisplayMessage(message: UiMessage): boolean {
  // A waiting question shows as the answer card below the conversation.
  if (message.askedQuestions) return message.askedQuestions.status !== 'waiting'
  if (!isToolSummaryMessage(message)) return true
  if (!message.toolCall) return message.text.trim().length > 0
  if (message.mcpApp) return true
  if (
    message.toolCall.status === 'failed' &&
    message.toolCall.tone === 'warning' &&
    message.toolCall.statusLabel !== 'Connection issue'
  ) {
    return false
  }
  return message.toolCall.status !== 'completed'
}

function isToolSummaryMessage(message: UiMessage): boolean {
  const type = message.messageType ?? ''
  return type === 'mcpToolCall' || type === 'webSearch' || type === 'collabAgentToolCall'
}

function isToolSummaryInProgress(message: UiMessage): boolean {
  if (!isToolSummaryMessage(message)) return false
  if (message.toolCall) return message.toolCall.status === 'inProgress'
  const normalizedText = message.text.trim().toLowerCase()
  return (
    normalizedText.startsWith('calling ') ||
    normalizedText.startsWith('running ') ||
    normalizedText.startsWith('searching ')
  )
}

function shouldRenderDetailsPayload(message: UiMessage): boolean {
  if (!message.rawPayload || message.rawPayload.length === 0) return false
  if (isToolSummaryMessage(message)) return false
  return message.isUnhandled === true
}

function detailsSummaryLabel(message: UiMessage): string {
  return 'Details'
}

function toolCallStatusLabel(message: UiMessage): string {
  const customLabel = message.toolCall?.statusLabel?.trim()
  if (customLabel) return customLabel
  const status = message.toolCall?.status
  if (status === 'inProgress') return 'Running'
  if (status === 'failed') return 'Failed'
  return 'Done'
}

function toolCallStatusClass(message: UiMessage): string {
  const status = message.toolCall?.status
  if (status === 'inProgress') return 'tool-call-row--active'
  if (status === 'failed') return 'tool-call-row--failed'
  return 'tool-call-row--done'
}

function toolCallToneClass(message: UiMessage): string {
  if (message.toolCall?.tone === 'warning') return 'tool-call-row--warning'
  if (message.toolCall?.tone === 'error') return 'tool-call-row--error'
  return ''
}

const expandedCommandIds = ref<Set<string>>(new Set())
const collapsingCommandIds = ref<Set<string>>(new Set())
const prevCommandStatuses = ref<Record<string, string>>({})

function isCommandExpanded(message: UiMessage): boolean {
  if (message.commandExecution?.status === 'inProgress') return true
  if (collapsingCommandIds.value.has(message.id)) return true
  return expandedCommandIds.value.has(message.id)
}

function isCommandCollapsing(message: UiMessage): boolean {
  return collapsingCommandIds.value.has(message.id)
}

function toggleCommandExpand(message: UiMessage): void {
  if (message.commandExecution?.status === 'inProgress') return
  const next = new Set(expandedCommandIds.value)
  if (next.has(message.id)) next.delete(message.id)
  else next.add(message.id)
  expandedCommandIds.value = next
}

function commandStatusLabel(message: UiMessage): string {
  const ce = message.commandExecution
  if (!ce) return ''
  switch (ce.status) {
    case 'inProgress': return '⟳ Running'
    case 'completed': return ce.exitCode === 0 ? '✓ Done' : `✗ Failed (exit code ${ce.exitCode ?? '?'})`
    case 'failed': return '✗ Failed'
    case 'declined': return '⊘ Declined'
    case 'interrupted': return '⊘ Stopped'
    default: return ''
  }
}

function commandStatusClass(message: UiMessage): string {
  const s = message.commandExecution?.status
  if (s === 'inProgress') return 'cmd-status-running'
  if (s === 'completed' && message.commandExecution?.exitCode === 0) return 'cmd-status-ok'
  return 'cmd-status-error'
}

function scheduleCollapse(messageId: string): void {
  const nextCollapsing = new Set(collapsingCommandIds.value)
  nextCollapsing.add(messageId)
  collapsingCommandIds.value = nextCollapsing
  setTimeout(() => {
    const next = new Set(collapsingCommandIds.value)
    next.delete(messageId)
    collapsingCommandIds.value = next
  }, 1000)
}

const props = defineProps<{
  messages: UiMessage[]
  /** The model list the composer shows, so the details sheet names models the same way. */
  modelOptions?: AvailableModel[]
  pendingRequests: UiServerRequest[]
  liveOverlay: UiLiveOverlay | null
  isLoading: boolean
  activeThreadId: string
  scrollState: ThreadScrollState | null
  isTurnInProgress?: boolean
  isForkingThread?: boolean
  isRollingBack?: boolean
  threadCwd?: string
  threadHasWorktree?: boolean
  hasEarlierMessages?: boolean
  isLoadingEarlierMessages?: boolean
  earlierLoadError?: string
  submitQuestionAnswer?: (threadId: string, text: string) => Promise<void>
  /**
   * Where to pin what the chat waits on, as a Teleport target: a started task pins its chat's
   * approvals and questions above its reply bar instead of at the end of the feed.
   */
  pinRequestsTo?: string
  /**
   * The page shows the task's brief above the conversation (a started task's page): the message
   * that carried it into the chat leaves the feed, and the `before` slot gets it as `brief`.
   * Without it, that message shows as a small "Task brief" marker.
   */
  briefAbove?: boolean
  /**
   * How the feed draws: "conversation" for a channel's chat or a task's own chat, as Duet's
   * conversations, each of Claude's replies in a card that hugs its words; "session", the default,
   * keeps the bare text of a coding chat.
   */
  look?: 'conversation' | 'session'
}>()

const emit = defineEmits<{
  updateScrollState: [payload: { threadId: string; state: ThreadScrollState }]
  respondServerRequest: [payload: { id: number; result?: unknown; error?: { code?: number; message: string } }]
  rollback: [payload: { turnIndex: number }]
  fork: [payload: { turnIndex: number; target: 'workspace' | 'worktree' }]
  addResponseAnnotation: [annotation: ResponseTextAnnotation]
  loadEarlier: []
}>()

const conversationRootRef = ref<HTMLElement | null>(null)
const conversationListRef = ref<HTMLElement | null>(null)
const bottomAnchorRef = ref<HTMLElement | null>(null)
const modalImageUrl = ref('')
const showScrollToBottom = ref(false)
const requestPlaces = computed(() => placeRequests(props.pendingRequests, Boolean(props.pinRequestsTo)))
const pinnedRequests = computed(() => requestPlaces.value.pinned)
function pinKey(request: UiServerRequest): string {
  return `pinned:${request.threadId}:${request.id}`
}
/** The pinned request Jo opened from its line; the oldest shows in full until then, or once it is answered. */
const pickedPinKey = ref('')
const openPinKey = computed(() => {
  const keys = pinnedRequests.value.map(pinKey)
  return keys.includes(pickedPinKey.value) ? pickedPinKey.value : keys[0] ?? ''
})
/** One word for an OK and an answer, as the chat's row and its task say it; the title says which. */
function pinnedKind(_request: UiServerRequest): string {
  return 'Needs input'
}
function pinnedTitle(request: UiServerRequest): string {
  if (isApprovalRequest(request)) return approvalSubject(request)
  const question = readRequestQuestions(request.params)[0]
  return question?.question.trim() || question?.header.trim() || 'A question'
}
const userInputRequests = computed(() => requestPlaces.value.feed.filter((request) => request.method === QUESTION_METHOD))
const otherPendingRequests = computed(() => requestPlaces.value.feed.filter((request) => request.method !== QUESTION_METHOD))
// Keep unfinished answers across chat navigation, with a bounded in-memory cache.
const questionDrafts = ref(new Map<string, RequestQuestionDraft>())
function questionDraftFor(request: UiServerRequest): RequestQuestionDraft {
  const key = JSON.stringify([request.threadId, request.id, request.itemId])
  if (!questionDrafts.value.has(key)) {
    if (questionDrafts.value.size >= 20) questionDrafts.value.delete(questionDrafts.value.keys().next().value!)
    questionDrafts.value.set(key, { index: 0, answers: new Map() })
  }
  return questionDrafts.value.get(key)!
}
const capturedResponseSelection = ref<CapturedResponseSelection | null>(null)
const responseAnnotationEditor = ref<CapturedResponseSelection | null>(null)
const responseAnnotationDraft = ref('')
const editingResponseAnnotationId = ref<string | null>(null)
const hoveredResponseAnnotationId = ref<string | null>(null)
const forkDialogMessage = ref<UiMessage | null>(null)
const hasCoarsePointer = ref(false)
const responseSelectionPointerType = ref<ResponseSelectionPointerType>('')
const responseAnnotationMarkers = ref<ResponseAnnotationMarker[]>([])
const responseAnnotationAnchors = new Map<string, CapturedResponseSelection>()
const composerDraftStore = useComposerDraftStore()
const responseTextAnnotations = computed(() =>
  composerDraftStore.draftFor(props.activeThreadId).responseTextAnnotations,
)
function updateResponseAnnotation(annotationId: string, annotation: string): void {
  composerDraftStore.updateResponseAnnotation(props.activeThreadId, annotationId, annotation)
}
let responseAnnotationDictationTarget: { threadId: string; selection: CapturedResponseSelection; annotationId: string } | null = null
const {
  state: responseAnnotationDictationState,
  statusText: responseAnnotationDictationStatus,
  isStarting: isStartingResponseAnnotationDictation,
  canRetry: canRetryResponseAnnotationDictation,
  retryTranscription: retryResponseAnnotationTranscription,
  isSupported: isResponseAnnotationDictationSupported,
  startRecording: startResponseAnnotationRecording,
  stopRecording: stopResponseAnnotationRecording,
  finishRecording: finishResponseAnnotationRecording,
  cancelRecording: cancelResponseAnnotationRecording,
  level: responseAnnotationDictationLevel,
} = useDictation({
  meter: true,
  onTranscript: (text) => {
    const target = responseAnnotationDictationTarget
    if (!target) return
    if (target.threadId === props.activeThreadId && responseAnnotationEditor.value?.messageId === target.selection.messageId) {
      responseAnnotationDraft.value = responseAnnotationDraft.value
        ? `${responseAnnotationDraft.value}\n${text}` : text
      // On a phone, focusing would raise the keyboard over Add right after speaking.
      if (!useDockedResponseSelectionActions.value) {
        void nextTick(() => document.querySelector<HTMLTextAreaElement>('.response-annotation-input')?.focus())
      }
    } else {
      const annotations = composerDraftStore.draftFor(target.threadId).responseTextAnnotations
      const existing = annotations.find((annotation) => annotation.id === target.annotationId)
      if (existing) existing.annotation = existing.annotation ? `${existing.annotation}\n${text}` : text
      else annotations.push({ id: target.annotationId, text: target.selection.text, sourceMessageId: target.selection.messageId, annotation: text })
    }
    responseAnnotationDictationTarget = null
  },
})
/** Add pressed while still speaking: the comment is added once its words arrive. */
const isAddingAfterDictation = ref(false)
const responseAnnotationRecordingSeconds = ref(0)
let responseAnnotationRecordingTimer: ReturnType<typeof setInterval> | null = null
watch(responseAnnotationDictationState, (state) => {
  if (responseAnnotationRecordingTimer) clearInterval(responseAnnotationRecordingTimer)
  responseAnnotationRecordingTimer = null
  if (state !== 'recording') return
  const startedAt = Date.now()
  responseAnnotationRecordingSeconds.value = 0
  responseAnnotationRecordingTimer = setInterval(() => {
    responseAnnotationRecordingSeconds.value = Math.floor((Date.now() - startedAt) / 1000)
  }, 250)
})
const responseAnnotationRecordingTime = computed(() => {
  const seconds = responseAnnotationRecordingSeconds.value
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})
/** Five bars that follow the microphone level, so the user sees it hears them. */
const responseAnnotationLevelBars = computed(() => {
  const level = responseAnnotationDictationLevel.value
  return [0.45, 0.75, 1, 0.75, 0.45].map((weight) => Math.max(0.18, Math.min(1, level * weight * 1.6)))
})
const responseAnnotationMarkerPreview = computed(() => {
  if (!hoveredResponseAnnotationId.value || responseAnnotationEditor.value) return null
  const marker = responseAnnotationMarkers.value.find((item) => item.id === hoveredResponseAnnotationId.value)
  return marker?.annotation.annotation?.trim() ? marker : null
})
const useDockedResponseSelectionActions = computed(() =>
  shouldUseDockedResponseSelectionActions(
    hasCoarsePointer.value,
    responseSelectionPointerType.value,
  ),
)
const asyncQuestionDrafts = ref(new Map<string, AsyncQuestionDraft>())
function asyncQuestionDraftFor(question: AsyncQuestion): AsyncQuestionDraft {
  const key = `${props.activeThreadId}:${question.id}`
  if (!asyncQuestionDrafts.value.has(key)) {
    if (asyncQuestionDrafts.value.size >= 100) {
      const removable = [...asyncQuestionDrafts.value].find(([, draft]) => !draft.sending && !draft.dictating)
      if (removable) asyncQuestionDrafts.value.delete(removable[0])
    }
    asyncQuestionDrafts.value.set(key, { choice: question.options.length ? 0 : -1, text: '', sending: false, dictating: false, error: '' })
  }
  return asyncQuestionDrafts.value.get(key)!
}
const asyncQuestionAnswers = computed(() => {
  const answers = new Map<string, string>()
  for (const message of props.messages) {
    if (message.role !== 'user' || message.id.startsWith('optimistic-') || ['userMessage.failed', 'userMessage.steering'].includes(message.messageType ?? '')) continue
    for (const reply of readAsyncQuestionReplies(message.text)) answers.set(reply.questionItemId, reply.answer)
  }
  return answers
})
/** Earlier results of an MCP app that a later call in the same turn replaced. */
function supersededAppMessageIds(messages: UiMessage[]): Set<string> {
  const superseded = new Set<string>()
  const latestAppMessageByTurnAndResource = new Map<string, string>()
  for (const message of messages) {
    if (!message.mcpApp) continue
    const key = `${message.turnId ?? ''}\u0000${message.mcpApp.server}\u0000${message.mcpApp.resourceUri}`
    const previousMessageId = latestAppMessageByTurnAndResource.get(key)
    if (previousMessageId) superseded.add(previousMessageId)
    latestAppMessageByTurnAndResource.set(key, message.id)
  }
  return superseded
}

/** A reply sent from a question card reads as the question and its answer. */
function withReadableQuestionReplies(message: UiMessage): UiMessage {
  const replies = message.role === 'user' ? readAsyncQuestionReplies(message.text) : []
  return replies.length ? { ...message, text: replies.map((reply) => `${reply.question}\n\n${reply.answer}`).join('\n\n') } : message
}

const visibleMessages = computed(() => {
  const superseded = supersededAppMessageIds(props.messages)
  return props.messages
    .filter((message) => !superseded.has(message.id) && shouldDisplayMessage(message))
    .map(withReadableQuestionReplies)
})

const { isMobile } = useMobile()
/** The open chat's messages including the finished steps the page leaves out, which fold into work logs. */
const threadMessages = inject(THREAD_MESSAGES_KEY, null)
const sourceMessages = computed(() => {
  const all = threadMessages?.value
  if (!all || all.length < props.messages.length) return props.messages
  const ids = new Set(all.map((message) => message.id))
  // Only trust the full list while it is the same chat as the messages given.
  return props.messages.every((message) => ids.has(message.id)) ? all : props.messages
})
function asyncQuestionSentAnswer(question: AsyncQuestion): string | undefined {
  return asyncQuestionAnswers.value.get(question.id) ?? asyncQuestionDrafts.value.get(`${props.activeThreadId}:${question.id}`)?.sent
}

/**
 * Codex questions on phones still waiting for an answer, shown after the
 * conversation. A question goes out of date once the user writes another message.
 */
const pendingAsyncQuestionMessages = computed(() => {
  const messages = sourceMessages.value
  let lastUserIndex = messages.length - 1
  while (lastUserIndex >= 0 && messages[lastUserIndex]!.role !== 'user') lastUserIndex -= 1
  return messages.filter((message, index) => Boolean(message.asyncQuestions?.length)
    && index > lastUserIndex
    && message.asyncQuestions!.some((question) => asyncQuestionSentAnswer(question) === undefined))
})

function asyncQuickReplies(message: UiMessage) {
  return quickRepliesForAsync(message.asyncQuestions ?? [])
}

async function answerAsyncQuestion(question: AsyncQuestion, answer: string): Promise<void> {
  const draft = asyncQuestionDraftFor(question)
  if (!props.submitQuestionAnswer || draft.sending || asyncQuestionSentAnswer(question) !== undefined) return
  draft.sending = true
  draft.error = ''
  try {
    await props.submitQuestionAnswer(props.activeThreadId, encodeAsyncQuestionReply(question, answer))
    draft.sent = answer
  } catch (error) {
    draft.error = error instanceof Error ? error.message : 'Couldn’t send your answer. Try again.'
  } finally {
    draft.sending = false
  }
}

function requestQuickReplies(request: UiServerRequest) {
  return quickRepliesForRequest(readRequestQuestions(request.params))
}

function waitNoteFor(request: UiServerRequest): string {
  return requestWaitNote(request.params, agentNameForThreadId(request.threadId))
}

function answerRequestQuickly(request: UiServerRequest, answer: string): void {
  const question = requestQuickReplies(request)
  if (!question || request.replyState === 'sending') return
  emit('respondServerRequest', { id: request.id, result: { answers: { [question.questionId]: { answers: [answer] } } } })
}

function openQuestionSheet(message: UiMessage): void {
  const asked = message.askedQuestions
  const items = asked
    ? asked.questions.map((question) => ({
      header: question.header,
      question: question.question,
      answer: asked.status === 'answered' ? question.answer || 'No answer' : 'Not answered',
    }))
    : (message.asyncQuestions ?? []).map((question) => ({
      header: '',
      question: question.title,
      answer: asyncQuestionSentAnswer(question) ?? 'Not answered',
    }))
  workSheetView.value = { kind: 'question', items }
}

/** Approvals answered in this page; the server forgets a request once it has its answer. */
const answeredApprovalRecords = ref<AnsweredApproval[]>([])
// A reply that failed brings its card back, so its answer no longer stands.
const failedReplyKeys = computed(() => props.pendingRequests
  .filter((request) => request.replyState === 'failed')
  .map((request) => `${request.threadId}:${request.id}`)
  .join('\n'))
watch(failedReplyKeys, (keys) => {
  const failed = new Set(keys.split('\n'))
  const kept = answeredApprovalRecords.value.filter((record) => !failed.has(record.key))
  if (kept.length !== answeredApprovalRecords.value.length) answeredApprovalRecords.value = kept
})
const answeredApprovals = computed(() => {
  const pendingKeys = new Set(props.pendingRequests.map((request) => `${request.threadId}:${request.id}`))
  return answeredApprovalRecords.value.filter((record) =>
    record.threadId === props.activeThreadId && !pendingKeys.has(record.key))
})
/** The to-do this chat was started from, the task whose own chat it is, and to-dos by id for the to-do tool's rows. */
const { chatTodo, ownTask, briefTask, todoById } = useChatTodos(toRef(props, 'activeThreadId'))
/** The files this chat made or changed, for the cards under its replies and its file links. */
const madeItems = ref<MadeItem[]>([])
/** The turn still running, while one is. */
const liveTurnId = computed(() => props.isTurnInProgress
  ? [...sourceMessages.value].reverse().find((message) => message.turnId)?.turnId ?? null
  : null)
const foldedConversation = computed(() => {
  const superseded = supersededAppMessageIds(sourceMessages.value)
  return buildFoldedConversation({
    messages: sourceMessages.value.filter((message) => !superseded.has(message.id)).map(withReadableQuestionReplies),
    shownIds: new Set(visibleMessages.value.map((message) => message.id)),
    isTurnInProgress: props.isTurnInProgress === true,
    pendingQuestionMessageIds: new Set(pendingAsyncQuestionMessages.value.map((message) => message.id)),
    answeredApprovals: answeredApprovals.value,
  })
})
const unplacedApprovalRun = computed<WorkRun | null>(() => {
  const approvals = foldedConversation.value.unplacedApprovals ?? []
  if (approvals.length === 0) return null
  return {
    key: 'work:answered-approvals',
    turnId: null,
    turnIndex: undefined,
    live: false,
    parts: approvals.map((approval) => ({ kind: 'pill' as const, pill: { kind: 'approval' as const, key: `approval:${approval.key}`, approval } })),
  }
})
/** The Made cards under each turn's reply (madeCardsByMessage). */
const madeCards = computed(() => madeCardsByMessage(foldedConversation.value.rows, madeItems.value))
/**
 * Duet's conversation, with each turn's work folded into work logs. In a task's own chat, a changes
 * card whose files all show as Made cards under its reply folds into its turn's work log as one
 * step, since it would only repeat them. A reply to [Task] notes that wrote nothing leaves the feed
 * with its notes.
 */
const conversation = computed(() => withoutSilentNoteReplies(ownTask.value
  ? foldChangesIntoWorkLog(foldedConversation.value, changesShownAsMade(foldedConversation.value.rows, madeCards.value))
  : foldedConversation.value, liveTurnId.value))
/**
 * The message that carried a task's brief into its own chat, and where it shows (taskBriefView):
 * above, in the brief the page draws (briefAbove), so it leaves the feed; else as a "Task brief"
 * marker, or as its scheduled run's marker when a [Repeat] part leads it.
 */
const brief = computed(() => taskBriefView(sourceMessages.value, { isTaskChat: briefTask.value !== null, briefAbove: props.briefAbove === true }))
const briefMessage = computed(() => brief.value?.message ?? null)
const briefMarkerId = computed(() => (brief.value?.shown === 'marker' ? brief.value.message.id : null))
/**
 * The conversation's rows, without a brief the page shows above it, and in a conversation without
 * a work log that shows nothing, as one that only kept CodexUI's books.
 */
const shownRows = computed(() => {
  const hidden = brief.value?.shown === 'above' ? brief.value.message.id : null
  const look = props.look ?? 'session'
  return conversation.value.rows.filter((row) => {
    if (row.id === hidden) return false
    const run = row.messageType === WORK_LOG_MESSAGE_TYPE ? conversation.value.runs.get(row.id) : undefined
    return !run || workLogShows(run, look)
  })
})

/**
 * What CodexUI sent by itself, and Claude's notice that it stopped at a usage limit, as one quiet
 * line each instead of Jo's bubble or a reply card: "Continued after a restart", "Stopped at the
 * 5-hour limit · resets 4:10 PM". A notice and the switch to another account that followed it read
 * as one line, so that message's own row is folded (quietNotesFor).
 */
const quiet = computed(() => quietNotesFor(shownRows.value))
const quietNotes = computed(() => quiet.value.notes)

/** What the list renders. */
const streamMessages = computed(() => (quiet.value.folded.size > 0
  ? shownRows.value.filter((row) => !quiet.value.folded.has(row.id))
  : shownRows.value))

/**
 * The answers the chat's last reply offers, as chips under it, when it ends by asking Jo to pick
 * (replyOptions.ts) and nothing has happened since: no reply running, no request waiting, nothing
 * sent after it. A tap sends the answer as Jo's message.
 */
const replyChoices = computed(() => {
  if (props.isTurnInProgress || props.pendingRequests.length > 0 || pendingAsyncQuestionMessages.value.length > 0) return null
  const rows = streamMessages.value
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    if (row.role === 'user') return null
    if (row.role !== 'assistant' || !row.text.trim()) continue
    const found = replyOptions(row.text)
    return found ? { messageId: row.id, question: found.question, options: found.options.map((option) => ({ label: option, value: option, detail: '' })) } : null
  }
  return null
})
const replyChoiceState = ref({ sending: false, error: '' })
watch(() => replyChoices.value?.messageId, () => { replyChoiceState.value = { sending: false, error: '' } })

async function answerReplyChoice(answer: string): Promise<void> {
  if (!props.submitQuestionAnswer || replyChoiceState.value.sending) return
  replyChoiceState.value = { sending: true, error: '' }
  try {
    await props.submitQuestionAnswer(props.activeThreadId, answer)
    replyChoiceState.value = { sending: false, error: '' }
  } catch (error) {
    replyChoiceState.value = { sending: false, error: error instanceof Error ? error.message : 'Couldn’t send your answer. Try again.' }
  }
}

/** The open chat's thread, read state at the start of this visit, plan and session, from the app state. */
const openChatContext = inject(OPEN_CHAT_CONTEXT_KEY, null)
const openChat = computed(() => openChatContext?.value.thread?.id === props.activeThreadId ? openChatContext.value : null)
const { detailsThreadId, openChatDetails, closeChatDetails } = useChatDetailsSheet()

const router = useRouter()
const { openTask } = useTaskPage()
const taskStates = useTaskStates()
/** The tasks this chat follows (or its channel holds) that are at work now: live rows end the feed. */
const runningTasks = computed(() => taskStates && props.activeThreadId ? taskStates.runningFor(props.activeThreadId) : [])
/** Opens the Tasks tab, where the to-dos are. */
function openTodoList(): void {
  void router.push({ name: 'tasks' })
}

/** A to-do tool row opens its task (its conversation once started); one that names no to-do, Tasks. */
function openTodoFromRow(todoId: string): void {
  if (todoId) openTask(todoId)
  else openTodoList()
}

/** Replies render as markdown, their task links marked with each task's live state for its glyph, as its Tasks row. */
function renderReply(text: string): string {
  return withTaskLinkStates(renderMarkdown(text), (todoId) => todoLinkState(todoById.value.get(todoId), taskStates?.rowsById.value.get(todoId)?.state))
}
const detailsOpen = computed(() => Boolean(props.activeThreadId) && detailsThreadId.value === props.activeThreadId)

/** Review cards by message id, so the details sheet's Changes list can open a file's review. */
const reviewCards = new Map<string, { openReview: (path?: string) => void }>()
/** The changes card being opened from the details sheet, kept rendered while its review is open. */
const reviewTargetId = ref<string | null>(null)
function registerReviewCard(messageId: string, card: unknown): void {
  const instance = card as { openReview?: (path?: string) => void } | null
  if (instance?.openReview) reviewCards.set(messageId, instance as { openReview: (path?: string) => void })
  else reviewCards.delete(messageId)
}

async function openReviewForFile(file: ChangedFile): Promise<void> {
  closeChatDetails()
  // A changes card folded into a work log (a task's file, shown as its Made card) opens the file.
  const folded = !streamMessages.value.some((row) => row.id === file.messageId) && madeItemForPath(madeItems.value, file.path)
  if (folded) {
    filePreview.value = { threadId: props.activeThreadId, item: folded }
    return
  }
  reviewTargetId.value = file.messageId
  await nextTick()
  await nextTick()
  // Let the details sheet close before the review dialog opens.
  window.setTimeout(() => reviewCards.get(file.messageId)?.openReview(file.path), 200)
}
const agentName = computed(() => agentNameForThreadId(props.activeThreadId))

const turnTimes = computed(() => turnTimesFrom(sourceMessages.value))
/** The channel whose chat this is: each check-in's reply opens with a greeting under its drawing. */
const { channelForThread } = useChannels()
const chatChannel = computed(() => channelForThread(props.activeThreadId))
const greetings = computed(() => (chatChannel.value ? checkInGreetings(streamMessages.value) : new Map<string, string>()))
const timeLabels = computed(() => timeLabelsByRowId(streamMessages.value, turnTimes.value))
/** The row the orange "New" line goes above, fixed for this visit by what Jo had read when it began. */
const newDividerRowId = computed(() => {
  const unread = openChat.value?.unreadSince
  if (!unread || unread.threadId !== props.activeThreadId) return null
  return firstNewRowId(streamMessages.value, turnTimes.value, unread.readAtIso)
})

/** Claude's latest TodoWrite list, or Codex's latest plan update. */
const chatPlan = computed(() => claudePlanFromMessages(sourceMessages.value) ?? codexPlan(openChat.value?.codexPlan ?? null))
const planPill = computed(() => {
  const plan = chatPlan.value
  if (!props.isTurnInProgress || !isPlanCurrent(plan, liveTurnId.value)) return null
  const progress = planProgress(plan)
  return { label: planPillLabel(plan), done: progress.done, total: progress.total }
})

/** The newest reply; when one lands while Jo reads further up, a pill offers to jump to it. */
const latestReplyId = computed(() => [...streamMessages.value].reverse()
  .find((row) => row.role === 'assistant' && row.messageType !== WORK_LOG_MESSAGE_TYPE)?.id ?? null)
const unseenReplyId = ref<string | null>(null)
watch(() => [props.activeThreadId, latestReplyId.value] as const, ([threadId, replyId], previous) => {
  const [previousThreadId, previousReplyId] = previous ?? []
  if (threadId !== previousThreadId) {
    unseenReplyId.value = null
    return
  }
  if (replyId && previousReplyId && replyId !== previousReplyId && userHasScrolledAwayFromBottom.value) unseenReplyId.value = replyId
})

/** Where the list's own top edge shows content: below a phone's floating header. */
function visibleTopOffset(list: HTMLElement): number {
  return parseFloat(getComputedStyle(list).scrollPaddingTop) || 0
}

/** Scrolls `element` up to just under the header. */
function scrollToTop(list: HTMLElement, element: HTMLElement, gap: number): void {
  list.scrollTop += element.getBoundingClientRect().top - list.getBoundingClientRect().top - visibleTopOffset(list) - gap
}

function jumpToUnseenReply(): void {
  const list = conversationListRef.value
  const row = unseenReplyId.value ? list?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(unseenReplyId.value)}"]`) : null
  unseenReplyId.value = null
  if (!list || !row) {
    onScrollToBottomClick()
    return
  }
  scrollToTop(list, row, 16)
  emitScrollState(list)
}

/** The orange "New" line is below what shows: the ↓ button gets its dot, and takes Jo there. */
const newDividerBelow = ref(false)
/** The "New" line passes under the ↓ button, which steps aside rather than sit on it. */
const newDividerUnderJump = ref(false)
/** The bottom of the list the ↓ button covers, its 40 px and the space around it. */
const JUMP_BUTTON_BAND_PX = 60

function syncNewDividerPlace(list: HTMLElement): void {
  const divider = newDividerRowId.value ? list.querySelector<HTMLElement>('[data-new-divider]') : null
  if (!divider) {
    newDividerBelow.value = false
    newDividerUnderJump.value = false
    return
  }
  const bottom = list.getBoundingClientRect().bottom
  const line = divider.getBoundingClientRect()
  newDividerBelow.value = line.top > bottom - 4
  newDividerUnderJump.value = !newDividerBelow.value && line.bottom > bottom - JUMP_BUTTON_BAND_PX
}

const hasConversation = computed(() => props.messages.length > 0 || props.pendingRequests.length > 0 || Boolean(props.liveOverlay))
const showJumpButton = computed(() => hasConversation.value && (Boolean(unseenReplyId.value) || showScrollToBottom.value) && !newDividerUnderJump.value)
const jumpHasNews = computed(() => Boolean(unseenReplyId.value) || newDividerBelow.value)
const jumpLabel = computed(() => unseenReplyId.value ? `Go to ${agentName.value}'s new reply` : newDividerBelow.value ? 'Go to what is new' : 'Scroll to bottom')

function onJumpButtonClick(): void {
  if (unseenReplyId.value) {
    jumpToUnseenReply()
    return
  }
  const list = conversationListRef.value
  const divider = newDividerBelow.value ? list?.querySelector<HTMLElement>('[data-new-divider]') : null
  if (!list || !divider) {
    onScrollToBottomClick()
    return
  }
  scrollToTop(list, divider, 12)
  emitScrollState(list)
}

/** Opening a chat with something new lands on the "New" line instead of the bottom. */
let newDividerScrollUntil = 0
function scrollToNewDivider(): boolean {
  if (Date.now() > newDividerScrollUntil || !newDividerRowId.value) return false
  const list = conversationListRef.value
  const divider = list?.querySelector<HTMLElement>('[data-new-divider]')
  if (!list || !divider) return false
  newDividerScrollUntil = 0
  const target = list.scrollTop + divider.getBoundingClientRect().top - list.getBoundingClientRect().top - visibleTopOffset(list) - 24
  // Everything new already fits above the composer: stay at the bottom.
  if (target >= list.scrollHeight - list.clientHeight - 4) return false
  list.scrollTop = Math.max(0, target)
  userHasScrolledAwayFromBottom.value = true
  cancelBottomLock()
  emitScrollState(list)
  return true
}
watch(newDividerRowId, (rowId) => {
  if (rowId) void nextTick(() => requestAnimationFrame(() => { scrollToNewDivider() }))
}, { flush: 'post' })
const expandedWorkKeys = ref<Set<string>>(new Set())
const workSheetView = ref<WorkLogSheetView | null>(null)

/** The pill under a working turn: what its newest running step is doing. */
const activityPillLabel = computed(() => {
  const overlay = props.liveOverlay
  if (!overlay) return ''
  if (overlay.background) return overlay.activityLabel
  const messages = sourceMessages.value
  let start = messages.length
  while (start > 0 && messages[start - 1]!.role !== 'user') start -= 1
  return liveActivityLabel(messages.slice(start), overlay.activityLabel)
})

/**
 * The chip under the header, as Duet's "Reading a page": the working chat's current step, shown
 * once Jo has scrolled up from the pill that says it at the end of the feed. Not on a task's page
 * (briefAbove), as on Duet's: it opens on the brief, whose header says Working and whose current
 * step turns, and the chip would sit on its title.
 */
const statusChipLabel = computed(() => (props.liveOverlay && !props.liveOverlay.background && showScrollToBottom.value && !props.briefAbove
  ? activityPillLabel.value
  : ''))

function workRunFor(message: UiMessage): WorkRun | null {
  if (message.messageType !== WORK_LOG_MESSAGE_TYPE) return null
  return conversation.value.runs.get(message.id) ?? null
}

/** Opens or closes a work log segment, keeping its line where the user tapped it. */
function toggleWorkSegment(key: string, line: HTMLElement | null): void {
  const next = new Set(expandedWorkKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedWorkKeys.value = next
  const list = conversationListRef.value
  if (!list || !line) return
  const topBefore = line.getBoundingClientRect().top
  // Reading a turn's work is reading history: stop following the bottom.
  userHasScrolledAwayFromBottom.value = true
  cancelBottomLock()
  void nextTick(() => {
    list.scrollTop += line.getBoundingClientRect().top - topBefore
    emitScrollState(list)
  })
}

/** Claude Code files a finished background task as a user message. */
function isTaskNotification(message: UiMessage): boolean {
  return message.role === 'user' && message.text.trimStart().startsWith('<task-notification>')
}

const { openCard: openInboxCard } = useInboxCards()

/** Jo's answers from the inbox, which reach the chat as "[Inbox] …" messages. */
function inboxRepliesFor(message: UiMessage): InboxReply[] {
  const parts = message.role === 'user' ? parseChatMail(message.text) : []
  return parts.flatMap((part) => part.kind === 'inbox' ? [part.reply] : [])
}

/**
 * A message CodexUI sent with [Task] notes about the tasks this chat follows, a task's scheduled
 * run ([Repeat]), or messages another chat sent this task's chat, part by part; [] for any other.
 */
function taskMailFor(message: UiMessage): ChatMailPart[] {
  const parts = message.role === 'user' ? parseChatMail(message.text) : []
  return parts.some((part) => part.kind !== 'inbox') ? parts : []
}

const messageMenu = useMessageMenu({
  canFork: canForkMessage,
  canRollback: canRollbackMessage,
  fork: openForkDialog,
  rollback: onRollback,
  reply: replyToMessage,
})
/** The start of the message the phone menu acts on. */
const messageMenuPreview = computed(() => messageMenu.menuMessage.value?.text.replace(/\s+/gu, ' ').trim().slice(0, 200) ?? '')
/** A hover-capable fine pointer: a desktop shows the ⋯ under a message on hover. */
const desktopPointer = useMediaQuery('(hover: hover) and (pointer: fine)')
/** On a touch screen a tap on a message opens its actions instead, as in Duet; a long press still selects text. */
const messageTap = useMessageTap({
  enabled: computed(() => !desktopPointer.value),
  selectionShown: () => capturedResponseSelection.value !== null || responseAnnotationEditor.value !== null,
})

/** Jo's messages and the agent's replies get the "⋯" menu; background task notes, task updates, a task's brief and quiet lines do not. */
function hasMessageActions(message: UiMessage): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false
  if (isTaskNotification(message) || taskMailFor(message).length > 0 || message.asyncQuestions?.length || message.id === briefMarkerId.value) return false
  if (quietNotes.value.has(message.id)) return false
  return messageMenu.actionsFor(message).length > 0
}

/** Reply quotes the message into the composer, the way Add to chat quotes a selection. */
function replyToMessage(message: UiMessage): void {
  const text = replyQuote(message.text)
  if (!text) return
  emit('addResponseAnnotation', { id: createResponseAnnotationId(), text, sourceMessageId: message.id })
}

const expandedCode = ref<CodeBlockContent | null>(null)

function onConversationClick(event: MouseEvent): void {
  const block = handleCodeBlockClick(event)
  if (block) {
    expandedCode.value = block
    return
  }
  // A file on the host opens its preview here, as Duet opens a doc, instead of a broken tab.
  const path = fileLinkFromClick(event)
  if (path) {
    event.preventDefault()
    const item = madeItemForPath(madeItems.value, path)
    filePreview.value = item ? { threadId: props.activeThreadId, item } : { threadId: props.activeThreadId, missing: path }
    return
  }
  // A picture in a reply opens full size, with what the reply calls it.
  const target = event.target instanceof HTMLImageElement ? event.target : null
  if (target?.closest('.message-markdown-content, .work-narration') && !target.closest('a')) {
    replyImage.value = { src: target.currentSrc || target.src, label: target.alt }
    return
  }
  openActionsOnTap(event)
}

/** A plain tap on a message, on a touch screen, opens its actions: the sheet a desktop's ⋯ opens. */
function openActionsOnTap(event: MouseEvent): void {
  const card = event.target instanceof Element ? event.target.closest('.message-card') : null
  const messageId = card?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
  const message = messageId ? streamMessages.value.find((row) => row.id === messageId) : undefined
  if (!card || !message || !hasMessageActions(message)) return
  if (messageTap.verdict(event, card) === 'open') messageMenu.menuMessage.value = message
}

const filePreview = ref<FilePreview | null>(null)
const replyImage = ref<{ src: string; label: string } | null>(null)
/** Changes cards so far: a new one means a turn wrote files, and the list is read again. */
const changedTurns = computed(() => foldedConversation.value.rows.filter((message) => message.messageType === 'turnDiff').length)
watch([() => props.activeThreadId, changedTurns], async ([threadId, turns]) => {
  if (!threadId || turns === 0) {
    madeItems.value = []
    return
  }
  const items = await fetchChatMade(threadId).catch(() => [] as MadeItem[])
  if (threadId === props.activeThreadId) madeItems.value = items
}, { immediate: true })

function isMessagePinned(message: UiMessage): boolean {
  return Boolean(message.mcpApp)
    || reviewTargetId.value === message.id
    || workRunFor(message)?.live === true
    || Boolean(message.asyncQuestions?.some((question) => {
      const draft = asyncQuestionDrafts.value.get(`${props.activeThreadId}:${question.id}`)
      return draft?.sending || draft?.dictating
    }))
    || message.commandExecution?.status === 'inProgress'
    || message.toolCall?.status === 'inProgress'
    || capturedResponseSelection.value?.messageId === message.id
    || responseAnnotationEditor.value?.messageId === message.id
    || responseTextAnnotations.value.some((annotation) => annotation.sourceMessageId === message.id)
}

function estimateMessageHeight(message: UiMessage): number {
  if (message.messageType === 'worked') return 24
  if (message.todoTool || message.id === briefMarkerId.value) return 44
  const run = workRunFor(message)
  if (run) return Math.max(44, run.parts.length * 46)
  if (message.subAgentActivity) return message.subAgentActivity.task ? 96 : 64
  if (message.commandExecution || message.toolCall) return 40
  return Math.max(48, Math.min(2000, Math.ceil(message.text.length / 70) * 24 + 32))
}

function onMessageContentResize(): void {
  if (shouldLockToBottom()) scheduleBottomLock(3)
  scheduleResponseAnnotationMarkerUpdate()
}

const responseSelectionAnchor = computed(() => createSelectionAnchor(capturedResponseSelection.value))
const responseAnnotationAnchor = computed(() => {
  if (useDockedResponseSelectionActions.value) {
    return createDockedResponseSelectionAnchor() ?? createSelectionAnchor(responseAnnotationEditor.value)
  }
  return createSelectionAnchor(responseAnnotationEditor.value)
})
const BOTTOM_THRESHOLD_PX = 16
const BOTTOM_RESET_THRESHOLD_PX = 20
const EARLIER_MESSAGES_THRESHOLD_PX = 180

let scrollRestoreFrame = 0
let bottomLockFrame = 0
let responseAnnotationMarkerFrame = 0
let responseSelectionFrame = 0
let responseSelectionSettleTimer = 0
let bottomLockFramesLeft = 0
let lastScrollMetrics: ConversationScrollMetrics | null = null
const userHasScrolledAwayFromBottom = ref(false)
let responseSelectionPointerIsDown = false
let responseSelectionChangedWhilePointerDown = false
let pendingResponseAnnotationSelection: CapturedResponseSelection | null = null
let coarsePointerMediaQuery: MediaQueryList | null = null
let viewportResizeObserver: ResizeObserver | null = null
let pendingPrependAnchor: {
  threadId: string
  scrollHeight: number
  scrollTop: number
} | null = null
const trackedPendingImages = new WeakSet<HTMLImageElement>()

function createSelectionAnchor(selection: CapturedResponseSelection | null): { getBoundingClientRect: () => DOMRect } | undefined {
  if (!selection) return undefined
  return {
    getBoundingClientRect: () => {
      try {
        const nextRect = selection.range.getBoundingClientRect()
        if (nextRect.width > 0 || nextRect.height > 0) return nextRect
      } catch {
        // The saved rectangle remains a stable fallback if the message rerenders.
      }
      return selection.rect
    },
  }
}

function createDockedResponseSelectionAnchor(): { getBoundingClientRect: () => DOMRect } | undefined {
  const root = conversationRootRef.value
  if (!root) return undefined
  return {
    getBoundingClientRect: () => {
      const rect = root.getBoundingClientRect()
      return DOMRect.fromRect({
        x: rect.left + rect.width / 2,
        y: rect.bottom - 8,
        width: 0,
        height: 0,
      })
    },
  }
}

function selectionCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'selection' : 'selections'}`
}

function readResponseSelection(surface: HTMLElement, message: UiMessage): CapturedResponseSelection | null {
  const selection = surface.ownerDocument.defaultView?.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0)
  if (!surface.contains(range.startContainer) || !surface.contains(range.endContainer)) return null

  const text = selection.toString().trim()
  if (!text) return null

  const rect = range.getBoundingClientRect()
  if (rect.width <= 0 && rect.height <= 0) return null

  return {
    messageId: message.id,
    text,
    range: range.cloneRange(),
    rect: DOMRect.fromRect(rect),
  }
}

function cancelScheduledResponseSelectionUpdate(): void {
  if (responseSelectionSettleTimer) {
    window.clearTimeout(responseSelectionSettleTimer)
    responseSelectionSettleTimer = 0
  }
  if (responseSelectionFrame) {
    cancelAnimationFrame(responseSelectionFrame)
    responseSelectionFrame = 0
  }
}

function scheduleResponseSelectionUpdate(callback: () => void, delayMs = 0): void {
  cancelScheduledResponseSelectionUpdate()
  const scheduleFrame = () => {
    responseSelectionSettleTimer = 0
    responseSelectionFrame = requestAnimationFrame(() => {
      responseSelectionFrame = 0
      if (!responseAnnotationEditor.value) callback()
    })
  }
  if (delayMs > 0) {
    responseSelectionSettleTimer = window.setTimeout(scheduleFrame, delayMs)
    return
  }
  scheduleFrame()
}

function clearCapturedResponseSelection(): void {
  cancelScheduledResponseSelectionUpdate()
  capturedResponseSelection.value = null
}

function cloneCapturedResponseSelection(
  selection: CapturedResponseSelection,
): CapturedResponseSelection {
  return {
    ...selection,
    range: selection.range.cloneRange(),
    rect: DOMRect.fromRect(selection.rect),
  }
}

function responseSelectionSurfaceForRange(range: Range): HTMLElement | null {
  const startElement = range.startContainer instanceof Element
    ? range.startContainer
    : range.startContainer.parentElement
  const surface = startElement?.closest<HTMLElement>('[data-response-selection-surface]') ?? null
  if (!surface || !surface.contains(range.endContainer)) return null
  return surface
}

function updateResponseSelectionFromDocument(): void {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    capturedResponseSelection.value = null
    return
  }
  const range = selection.getRangeAt(0)
  const surface = responseSelectionSurfaceForRange(range)
  const messageId = surface?.dataset.responseMessageId
  const message = messageId
    ? visibleMessages.value.find((item) => item.id === messageId)
    : undefined
  capturedResponseSelection.value = surface && message
    ? readResponseSelection(surface, message)
    : null
}

function updateResponseSelection(surface: HTMLElement, message: UiMessage): void {
  if (responseAnnotationEditor.value) return
  capturedResponseSelection.value = readResponseSelection(surface, message)
}

function onResponseSelectionPointerDown(event: PointerEvent): void {
  responseSelectionPointerType.value = normalizeResponseSelectionPointerType(event.pointerType)
  responseSelectionPointerIsDown = true
  responseSelectionChangedWhilePointerDown = false
  pendingResponseAnnotationSelection = null
  clearCapturedResponseSelection()
}

function onResponseSelectionPointerUp(event: PointerEvent, message: UiMessage): void {
  const surface = event.currentTarget
  if (!(surface instanceof HTMLElement)) return
  responseSelectionPointerType.value = normalizeResponseSelectionPointerType(event.pointerType)
  const selectionChanged = responseSelectionChangedWhilePointerDown
  responseSelectionPointerIsDown = false
  responseSelectionChangedWhilePointerDown = false
  if (!shouldCaptureResponseSelectionAfterPointerUp(selectionChanged)) return
  scheduleResponseSelectionUpdate(
    () => updateResponseSelection(surface, message),
    responseSelectionSettleDelay(useDockedResponseSelectionActions.value),
  )
}

function onResponseSelectionKeyUp(event: KeyboardEvent, message: UiMessage): void {
  const surface = event.currentTarget
  if (!(surface instanceof HTMLElement)) return
  responseSelectionPointerType.value = ''
  scheduleResponseSelectionUpdate(() => updateResponseSelection(surface, message))
}

function preventPopoverAutoFocus(event: Event): void {
  event.preventDefault()
}

function dismissResponseSelection(): void {
  responseSelectionPointerIsDown = false
  responseSelectionChangedWhilePointerDown = false
  pendingResponseAnnotationSelection = null
  clearCapturedResponseSelection()
  window.getSelection()?.removeAllRanges()
}

function onResponseSelectionPopoverOpenChange(open: boolean): void {
  if (!open && capturedResponseSelection.value && !responseAnnotationEditor.value) {
    dismissResponseSelection()
  }
}

function snapshotResponseSelectionForAnnotationEditor(): void {
  const selection = capturedResponseSelection.value
  pendingResponseAnnotationSelection = selection
    ? cloneCapturedResponseSelection(selection)
    : null
}

function openResponseAnnotationEditor(): void {
  const selection = pendingResponseAnnotationSelection ?? capturedResponseSelection.value
  pendingResponseAnnotationSelection = null
  if (!selection) return
  cancelScheduledResponseSelectionUpdate()
  responseAnnotationEditor.value = cloneCapturedResponseSelection(selection)
  editingResponseAnnotationId.value = null
  responseAnnotationDraft.value = ''
  capturedResponseSelection.value = null
  window.getSelection()?.removeAllRanges()
}

let responseAnnotationOpenedToSpeak = false

/** Opens the comment editor already listening, from the selected text's actions. */
function speakResponseAnnotation(): void {
  responseAnnotationOpenedToSpeak = true
  openResponseAnnotationEditor()
  if (responseAnnotationEditor.value) toggleResponseAnnotationDictation()
  else responseAnnotationOpenedToSpeak = false
}

/** Speaking needs no text field focus, which on a phone would raise the keyboard. */
function onResponseAnnotationOpenAutoFocus(event: Event): void {
  if (responseAnnotationOpenedToSpeak) event.preventDefault()
  responseAnnotationOpenedToSpeak = false
}

function closeResponseAnnotationEditor(): void {
  responseAnnotationDictationTarget = null
  isAddingAfterDictation.value = false
  cancelResponseAnnotationRecording()
  responseAnnotationEditor.value = null
  editingResponseAnnotationId.value = null
  responseAnnotationDraft.value = ''
  dismissResponseSelection()
}

function onResponseAnnotationPopoverOpenChange(open: boolean): void {
  if (!open && responseAnnotationEditor.value
    && responseAnnotationDictationState.value === 'idle'
    && !isStartingResponseAnnotationDictation.value
    && !canRetryResponseAnnotationDictation.value
    && !responseAnnotationDraft.value.trim()) closeResponseAnnotationEditor()
}

function createResponseAnnotationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `response-annotation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

async function addResponseAnnotationToComposer(): Promise<void> {
  if (isStartingResponseAnnotationDictation.value || isAddingAfterDictation.value) return
  if (responseAnnotationDictationState.value !== 'idle') {
    const editor = responseAnnotationEditor.value
    isAddingAfterDictation.value = true
    const transcribed = await finishResponseAnnotationRecording().finally(() => { isAddingAfterDictation.value = false })
    // A failed transcription keeps the editor open with Retry; a chat switch already saved the words.
    if (!transcribed || responseAnnotationEditor.value !== editor) return
  }
  const selection = responseAnnotationEditor.value
  if (!selection) return
  const annotation = responseAnnotationDraft.value.trim()
  const editingAnnotationId = editingResponseAnnotationId.value
  if (editingAnnotationId) {
    updateResponseAnnotation(editingAnnotationId, annotation)
    closeResponseAnnotationEditor()
    scheduleResponseAnnotationMarkerUpdate()
    return
  }

  const annotationId = createResponseAnnotationId()
  responseAnnotationAnchors.set(annotationId, {
    ...selection,
    range: selection.range.cloneRange(),
    rect: DOMRect.fromRect(selection.rect),
  })
  emit('addResponseAnnotation', {
    id: annotationId,
    text: selection.text,
    ...(annotation ? { annotation } : {}),
    sourceMessageId: selection.messageId,
  })
  closeResponseAnnotationEditor()
  scheduleResponseAnnotationMarkerUpdate()
}

function deleteEditingResponseAnnotation(): void {
  const annotationId = editingResponseAnnotationId.value
  if (!annotationId) return
  composerDraftStore.removeResponseAnnotation(props.activeThreadId, annotationId)
  closeResponseAnnotationEditor()
  scheduleResponseAnnotationMarkerUpdate()
}

function openResponseAnnotationMarker(annotationId: string): void {
  const anchor = responseAnnotationAnchors.get(annotationId)
  const annotation = responseTextAnnotations.value.find((item) => item.id === annotationId)
  if (!anchor || !annotation) return
  cancelScheduledResponseSelectionUpdate()
  editingResponseAnnotationId.value = annotationId
  hoveredResponseAnnotationId.value = null
  capturedResponseSelection.value = null
  responseAnnotationEditor.value = {
    ...anchor,
    range: anchor.range.cloneRange(),
    rect: DOMRect.fromRect(anchor.rect),
  }
  responseAnnotationDraft.value = annotation.annotation ?? ''
  window.getSelection()?.removeAllRanges()
  void nextTick(() => {
    document.querySelector<HTMLTextAreaElement>('.response-annotation-input')?.focus()
  })
}

function responseAnnotationMarkerStyle(marker: ResponseAnnotationMarker): Record<string, string> {
  return {
    left: `${marker.left}px`,
    top: `${marker.top}px`,
  }
}

function responseAnnotationMarkerPreviewStyle(marker: ResponseAnnotationMarker): Record<string, string> {
  const previewHalfWidth = 147
  const left = Math.min(
    Math.max(marker.left, 16 + previewHalfWidth),
    Math.max(16 + previewHalfWidth, window.innerWidth - 16 - previewHalfWidth),
  )
  const top = marker.top >= 60 ? marker.top - 44 : marker.top + 27
  return {
    left: `${left}px`,
    top: `${top}px`,
    transform: 'translateX(-50%)',
  }
}

function updateResponseAnnotationMarkers(): void {
  const scrollContainer = conversationListRef.value
  if (!scrollContainer || responseTextAnnotations.value.length === 0) {
    responseAnnotationMarkers.value = []
    return
  }

  const clipRect = scrollContainer.getBoundingClientRect()
  responseAnnotationMarkers.value = responseTextAnnotations.value.flatMap((annotation, index) => {
    const anchor = responseAnnotationAnchors.get(annotation.id)
    if (!anchor || !anchor.range.commonAncestorContainer.isConnected) return []

    const visibleRects = Array.from(anchor.range.getClientRects()).filter((rect) => {
      const midpointY = rect.top + rect.height / 2
      return rect.width > 0
        && rect.height > 0
        && rect.right >= clipRect.left
        && rect.right <= clipRect.right
        && midpointY >= clipRect.top
        && midpointY <= clipRect.bottom
    })
    if (visibleRects.length === 0) return []

    return [{
      id: annotation.id,
      label: index + 1,
      left: Math.min(window.innerWidth - 12.5, Math.max(12.5, ...visibleRects.map((rect) => rect.right))),
      top: Math.max(12.5, Math.min(...visibleRects.map((rect) => rect.top)) - 12.5),
      annotation,
    }]
  })
}

function scheduleResponseAnnotationMarkerUpdate(): void {
  if (responseAnnotationMarkerFrame) return
  responseAnnotationMarkerFrame = requestAnimationFrame(() => {
    responseAnnotationMarkerFrame = 0
    updateResponseAnnotationMarkers()
  })
}

function onResponseAnnotationInputKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.key !== 'Enter' || event.shiftKey || event.altKey) return
  event.preventDefault()
  void addResponseAnnotationToComposer()
}

function toggleResponseAnnotationDictation(): void {
  if (responseAnnotationDictationState.value === 'transcribing') return
  if (responseAnnotationDictationState.value === 'recording') {
    stopResponseAnnotationRecording()
    return
  }
  const selection = responseAnnotationEditor.value
  if (!selection) return
  responseAnnotationDictationTarget = {
    threadId: props.activeThreadId, selection,
    annotationId: editingResponseAnnotationId.value ?? createResponseAnnotationId(),
  }
  void startResponseAnnotationRecording()
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const action = responseSelectionPointerDownAction({
    isInteractiveTarget: Boolean(target.closest(
      '[data-response-selection-actions], [data-response-annotation-editor], .response-annotation-marker',
    )),
    hasAnnotationEditor: responseAnnotationEditor.value !== null,
    isResponseSurface: Boolean(target.closest('[data-response-selection-surface]')),
    hasCapturedSelection: capturedResponseSelection.value !== null,
  })
  if (action === 'close-editor') {
    if (responseAnnotationDictationState.value !== 'idle' || isStartingResponseAnnotationDictation.value || canRetryResponseAnnotationDictation.value || responseAnnotationDraft.value.trim()) return
    closeResponseAnnotationEditor()
    return
  }
  // iOS selection handles target the underlying response content. Let the
  // surface handler hide our dock and track the drag without clearing the range.
  if (action === 'dismiss-selection') dismissResponseSelection()
}

function onDocumentPointerUp(): void {
  if (!responseSelectionPointerIsDown) return
  const selectionChanged = responseSelectionChangedWhilePointerDown
  responseSelectionPointerIsDown = false
  responseSelectionChangedWhilePointerDown = false
  if (!shouldCaptureResponseSelectionAfterPointerUp(selectionChanged)) return
  scheduleResponseSelectionUpdate(
    updateResponseSelectionFromDocument,
    responseSelectionSettleDelay(useDockedResponseSelectionActions.value),
  )
}

function onDocumentPointerCancel(): void {
  responseSelectionPointerIsDown = false
  responseSelectionChangedWhilePointerDown = false
  pendingResponseAnnotationSelection = null
  scheduleResponseSelectionUpdate(
    updateResponseSelectionFromDocument,
    responseSelectionSettleDelay(useDockedResponseSelectionActions.value),
  )
}

function onDocumentSelectionChange(): void {
  if (responseAnnotationEditor.value) return
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    const retainSelection = shouldRetainResponseSelectionAfterCollapse({
      hasCapturedSelection: capturedResponseSelection.value !== null,
      isPointerDown: responseSelectionPointerIsDown,
      useDockedActions: useDockedResponseSelectionActions.value,
    })
    if (retainSelection) {
      if (responseSelectionPointerIsDown) responseSelectionChangedWhilePointerDown = true
      return
    }
    clearCapturedResponseSelection()
    return
  }
  if (responseSelectionPointerIsDown) {
    responseSelectionChangedWhilePointerDown = true
    return
  }
  scheduleResponseSelectionUpdate(
    updateResponseSelectionFromDocument,
    responseSelectionSettleDelay(useDockedResponseSelectionActions.value),
  )
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || (!capturedResponseSelection.value && !responseAnnotationEditor.value)) return
  event.preventDefault()
  event.stopPropagation()
  if (responseAnnotationEditor.value) closeResponseAnnotationEditor()
  else dismissResponseSelection()
}

function syncCoarsePointerPreference(event?: MediaQueryListEvent): void {
  hasCoarsePointer.value = event?.matches ?? coarsePointerMediaQuery?.matches ?? false
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function formatIsoTime(value: string): string {
  return formatWhen(value, Date.now()) || value
}

function readRequestReason(request: UiServerRequest): string {
  const params = asRecord(request.params)
  const reason = params?.reason
  return typeof reason === 'string' ? reason.trim() : ''
}

function requestAllowsDecision(request: UiServerRequest, decision: string): boolean {
  const available = asRecord(request.params)?.availableDecisions
  // Older servers do not advertise this list. Structured policy amendments need
  // their own review UI; never turn them into a broader session approval.
  return !Array.isArray(available) || available.includes(decision)
}

function requestTitle(request: UiServerRequest): string {
  if (request.method === 'item/commandExecution/requestApproval') return 'Permission to run a command'
  if (request.method === 'item/fileChange/requestApproval') return 'Permission to edit files'
  if (request.method === 'item/permissions/requestApproval' && asRecord(request.params)?.permissionKind === 'computerUse') return 'Permission to control this Mac'
  if (request.method === 'item/tool/call') return 'A tool needs an answer'
  return request.method
}

function requestCommand(request: UiServerRequest): string {
  if (request.method !== 'item/commandExecution/requestApproval') return ''
  const params = asRecord(request.params)
  if (typeof params?.command === 'string') return params.command
  return props.messages.find((message) => message.id === request.itemId)?.commandExecution?.command ?? ''
}

function requestPath(request: UiServerRequest): string {
  const params = asRecord(request.params)
  if (request.method === 'item/fileChange/requestApproval' && typeof params?.grantRoot === 'string') return `Wants to write to: ${params.grantRoot}`
  return typeof params?.cwd === 'string' ? `Folder: ${params.cwd}` : ''
}

function requestCommandDescription(request: UiServerRequest): string {
  return sourceMessages.value.find((message) => message.id === request.itemId)?.commandExecution?.description ?? ''
}

function approvalSubject(request: UiServerRequest): string {
  if (request.method === 'item/commandExecution/requestApproval') return requestCommand(request).trim().split('\n')[0] || 'Run a command'
  if (request.method === 'item/fileChange/requestApproval') return 'Edit files'
  if (asRecord(request.params)?.permissionKind === 'computerUse') return 'Control this Mac'
  return 'Use extra permissions'
}

function onRespondApproval(requestId: number, decision: ApprovalDecision): void {
  const request = props.pendingRequests.find((item) => item.id === requestId)
  if (request && isApprovalRequest(request)) {
    const record: AnsweredApproval = {
      key: `${request.threadId}:${request.id}`,
      threadId: request.threadId,
      turnId: request.turnId,
      itemId: request.itemId,
      subject: approvalSubject(request),
      decision,
    }
    answeredApprovalRecords.value = [...answeredApprovalRecords.value.filter((item) => item.key !== record.key), record].slice(-50)
  }
  emit('respondServerRequest', {
    id: requestId,
    result: { decision },
  })
}

function onRespondToolCallFailure(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: false,
      contentItems: [
        {
          type: 'inputText',
          text: 'Tool call rejected from codex-web-local UI.',
        },
      ],
    },
  })
}

function onRespondToolCallSuccess(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: true,
      contentItems: [],
    },
  })
}

function onRespondEmptyResult(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {},
  })
}

function onRejectUnknownRequest(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    error: {
      code: -32000,
      message: 'Rejected from codex-web-local UI.',
    },
  })
}

function canRollbackMessage(message: UiMessage): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false
  if (typeof message.turnIndex !== 'number') return false
  if (props.isTurnInProgress || props.isRollingBack) return false
  return true
}

function canForkMessage(message: UiMessage): boolean {
  if (message.role !== 'assistant') return false
  if (typeof message.turnIndex !== 'number') return false
  if (props.isTurnInProgress || props.isRollingBack || props.isForkingThread) return false
  return true
}

function openForkDialog(message: UiMessage): void {
  if (!canForkMessage(message)) return
  forkDialogMessage.value = message
}

function onForkDialogOpenChange(open: boolean): void {
  if (!open && !props.isForkingThread) forkDialogMessage.value = null
}

function submitFork(target: 'workspace' | 'worktree'): void {
  const message = forkDialogMessage.value
  if (!message || typeof message.turnIndex !== 'number' || props.isForkingThread) return
  emit('fork', { turnIndex: message.turnIndex, target })
  forkDialogMessage.value = null
}

/** Rolling back deletes this turn and every later one, so it always asks first. */
const rollbackCandidate = ref<UiMessage | null>(null)
const rollbackConfirmBody = computed(() => {
  const message = rollbackCandidate.value
  if (typeof message?.turnIndex !== 'number') return ''
  const lastTurnIndex = props.messages.reduce((last, item) => (
    typeof item.turnIndex === 'number' && item.turnIndex > last ? item.turnIndex : last
  ), message.turnIndex)
  const later = lastTurnIndex - message.turnIndex
  return later > 0
    ? `This removes this message and everything after it: ${later} more ${later === 1 ? 'message' : 'messages'} and their replies.`
    : 'This removes this message.'
})

function onRollback(message: UiMessage): void {
  if (!canRollbackMessage(message)) return
  rollbackCandidate.value = message
}

function onRollbackConfirmOpenChange(open: boolean): void {
  if (!open) rollbackCandidate.value = null
}

function confirmRollback(): void {
  const message = rollbackCandidate.value
  rollbackCandidate.value = null
  if (!message || !canRollbackMessage(message)) return
  emit('rollback', { turnIndex: message.turnIndex! })
}

function scrollToBottom(): void {
  const container = conversationListRef.value
  const anchor = bottomAnchorRef.value
  if (!container || !anchor) return
  container.scrollTop = container.scrollHeight
  anchor.scrollIntoView({ block: 'end' })
}

function isAtBottom(container: HTMLElement): boolean {
  const distance = container.scrollHeight - (container.scrollTop + container.clientHeight)
  return distance <= BOTTOM_THRESHOLD_PX
}

function distanceFromBottom(container: HTMLElement): number {
  return container.scrollHeight - (container.scrollTop + container.clientHeight)
}

function cancelBottomLock(): void {
  bottomLockFramesLeft = 0
  if (!bottomLockFrame) return
  cancelAnimationFrame(bottomLockFrame)
  bottomLockFrame = 0
}

function emitScrollState(container: HTMLElement): void {
  if (!props.activeThreadId) return
  lastScrollMetrics = readScrollMetrics(container)
  const atBottom = isAtBottom(container)
  showScrollToBottom.value = !atBottom
  syncNewDividerPlace(container)
  const maxScrollTop = Math.max(container.scrollHeight - container.clientHeight, 0)
  const scrollRatio = maxScrollTop > 0 ? Math.min(Math.max(container.scrollTop / maxScrollTop, 0), 1) : 1
  emit('updateScrollState', {
    threadId: props.activeThreadId,
    state: {
      scrollTop: container.scrollTop,
      isAtBottom: atBottom,
      scrollRatio,
    },
  })
}

function enforceBottomState(): void {
  const container = conversationListRef.value
  if (!container) return
  userHasScrolledAwayFromBottom.value = false
  scrollToBottom()
  emitScrollState(container)
}

function shouldLockToBottom(): boolean {
  return shouldFollowConversationBottom(userHasScrolledAwayFromBottom.value)
}

function runBottomLockFrame(): void {
  if (!shouldLockToBottom()) {
    cancelBottomLock()
    return
  }

  enforceBottomState()
  bottomLockFramesLeft -= 1
  if (bottomLockFramesLeft <= 0) {
    bottomLockFrame = 0
    return
  }
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function scheduleBottomLock(frames = 6): void {
  if (!shouldLockToBottom()) return
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  bottomLockFramesLeft = Math.max(frames, 1)
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function onPendingImageSettled(): void {
  scheduleBottomLock(3)
}

function bindPendingImageHandlers(): void {
  if (!shouldLockToBottom()) return
  const container = conversationListRef.value
  if (!container) return

  const images = container.querySelectorAll<HTMLImageElement>('img.message-image-preview')
  for (const image of images) {
    if (image.complete || trackedPendingImages.has(image)) continue
    trackedPendingImages.add(image)
    image.addEventListener('load', onPendingImageSettled, { once: true })
    image.addEventListener('error', onPendingImageSettled, { once: true })
  }
}

async function scheduleThreadOpenScroll(): Promise<void> {
  await nextTick()
  if (scrollRestoreFrame) {
    cancelAnimationFrame(scrollRestoreFrame)
  }
  scrollRestoreFrame = requestAnimationFrame(() => {
    scrollRestoreFrame = 0
    if (scrollToNewDivider()) return
    enforceBottomState()
    userHasScrolledAwayFromBottom.value = false
    bindPendingImageHandlers()
    scheduleBottomLock()
  })
}

async function scheduleContentScrollUpdate(): Promise<void> {
  await nextTick()
  if (scrollRestoreFrame) {
    cancelAnimationFrame(scrollRestoreFrame)
  }
  scrollRestoreFrame = requestAnimationFrame(() => {
    scrollRestoreFrame = 0
    const container = conversationListRef.value
    if (!container) return

    if (shouldLockToBottom()) {
      bindPendingImageHandlers()
      scheduleBottomLock()
      return
    }

    emitScrollState(container)
  })
}

function requestEarlierMessages(): void {
  const container = conversationListRef.value
  if (
    !container ||
    !props.activeThreadId ||
    !props.hasEarlierMessages ||
    props.isLoadingEarlierMessages ||
    pendingPrependAnchor
  ) {
    return
  }

  pendingPrependAnchor = {
    threadId: props.activeThreadId,
    scrollHeight: container.scrollHeight,
    scrollTop: container.scrollTop,
  }
  emit('loadEarlier')
}

async function restorePrependAnchor(): Promise<boolean> {
  const anchor = pendingPrependAnchor
  if (!anchor) return false
  await nextTick()

  const container = conversationListRef.value
  if (!container || anchor.threadId !== props.activeThreadId) {
    pendingPrependAnchor = null
    return false
  }

  const addedHeight = container.scrollHeight - anchor.scrollHeight
  if (addedHeight <= 0) return false

  container.scrollTop = anchor.scrollTop + addedHeight
  userHasScrolledAwayFromBottom.value = true
  pendingPrependAnchor = null
  emitScrollState(container)
  bindPendingImageHandlers()
  scheduleResponseAnnotationMarkerUpdate()
  return true
}

async function maybeLoadHistoryToFillViewport(): Promise<void> {
  await nextTick()
  const container = conversationListRef.value
  if (
    !container ||
    props.isLoading ||
    props.isLoadingEarlierMessages ||
    !props.hasEarlierMessages ||
    pendingPrependAnchor
  ) {
    return
  }
  if (container.scrollHeight <= container.clientHeight + 1) {
    requestEarlierMessages()
  }
}

watch(
  () => props.messages,
  async (next) => {
    if (props.isLoading) return

    for (const m of next) {
      if (m.messageType !== 'commandExecution' || !m.commandExecution) continue
      const prev = prevCommandStatuses.value[m.id]
      const cur = m.commandExecution.status
      if (prev === 'inProgress' && cur !== 'inProgress') {
        scheduleCollapse(m.id)
      }
      prevCommandStatuses.value[m.id] = cur
    }

    if (await restorePrependAnchor()) return
    await scheduleContentScrollUpdate()
  },
)

watch(
  () => props.isLoadingEarlierMessages,
  async (loading) => {
    if (loading) return
    if (await restorePrependAnchor()) return
    pendingPrependAnchor = null
    await maybeLoadHistoryToFillViewport()
  },
)

watch(
  () => [props.hasEarlierMessages, props.activeThreadId, props.isLoading] as const,
  () => {
    void maybeLoadHistoryToFillViewport()
  },
  { flush: 'post' },
)

watch(
  responseTextAnnotations,
  (annotations) => {
    const activeIds = new Set(annotations.map((annotation) => annotation.id))
    for (const annotationId of responseAnnotationAnchors.keys()) {
      if (!activeIds.has(annotationId)) responseAnnotationAnchors.delete(annotationId)
    }
    if (editingResponseAnnotationId.value && !activeIds.has(editingResponseAnnotationId.value)) {
      closeResponseAnnotationEditor()
    }
    void nextTick(scheduleResponseAnnotationMarkerUpdate)
  },
  { deep: true },
)

watch(
  () => props.pendingRequests,
  async () => {
    if (props.isLoading && props.pendingRequests.length === 0) return
    await scheduleContentScrollUpdate()
  },
)

watch(
  () => props.liveOverlay,
  async () => {
    if (props.isLoading) return
    await scheduleContentScrollUpdate()
  },
  { deep: true },
)

watch(
  () => props.isLoading,
  async (loading) => {
    if (loading) {
      showScrollToBottom.value = false
      return
    }
    if (shouldForceThreadOpenToBottom(props.activeThreadId, loading)) {
      await scheduleThreadOpenScroll()
    }
  },
)

watch(
  () => props.activeThreadId,
  async (_threadId, previousThreadId) => {
    const selection = responseAnnotationEditor.value
    if (previousThreadId && selection && (responseAnnotationDraft.value.trim() || responseAnnotationDictationState.value !== 'idle')) {
      const target = responseAnnotationDictationTarget
      const annotationId = editingResponseAnnotationId.value ?? target?.annotationId ?? createResponseAnnotationId()
      const annotations = composerDraftStore.draftFor(previousThreadId).responseTextAnnotations
      const annotation = { id: annotationId, text: selection.text, sourceMessageId: selection.messageId, annotation: responseAnnotationDraft.value.trim() }
      const existing = annotations.findIndex((entry) => entry.id === annotationId)
      if (existing >= 0) annotations.splice(existing, 1, annotation)
      else annotations.push(annotation)
    }
    if (isStartingResponseAnnotationDictation.value) {
      responseAnnotationDictationTarget = null
      cancelResponseAnnotationRecording()
    } else if (responseAnnotationDictationState.value === 'recording') stopResponseAnnotationRecording()
    modalImageUrl.value = ''
    rollbackCandidate.value = null
    reviewTargetId.value = null
    if (detailsThreadId.value && detailsThreadId.value !== props.activeThreadId) closeChatDetails()
    expandedWorkKeys.value = new Set()
    workSheetView.value = null
    messageMenu.reset()
    expandedCode.value = null
    clearChatMarkdownCache()
    expandedCommandIds.value = new Set()
    collapsingCommandIds.value = new Set()
    prevCommandStatuses.value = {}
    responseAnnotationEditor.value = null
    editingResponseAnnotationId.value = null
    responseAnnotationDraft.value = ''
    dismissResponseSelection()
    hoveredResponseAnnotationId.value = null
    responseAnnotationAnchors.clear()
    responseAnnotationMarkers.value = []
    showScrollToBottom.value = false
    unseenReplyId.value = null
    newDividerScrollUntil = Date.now() + 8000
    cancelBottomLock()
    lastScrollMetrics = null
    userHasScrolledAwayFromBottom.value = false
    pendingPrependAnchor = null
    if (shouldForceThreadOpenToBottom(props.activeThreadId, props.isLoading)) {
      await scheduleThreadOpenScroll()
    }
  },
  { flush: 'post', immediate: true },
)

function readScrollMetrics(container: HTMLElement): ConversationScrollMetrics {
  return { scrollTop: container.scrollTop, scrollHeight: container.scrollHeight, clientHeight: container.clientHeight }
}

function onConversationScroll(): void {
  const container = conversationListRef.value
  if (!container || (props.isLoading && props.pendingRequests.length === 0)) return
  const nextScrollTop = container.scrollTop
  if (didScrollAwayFromConversationBottom(lastScrollMetrics, readScrollMetrics(container))) {
    userHasScrolledAwayFromBottom.value = true
    cancelBottomLock()
  }
  if (distanceFromBottom(container) <= BOTTOM_RESET_THRESHOLD_PX) {
    userHasScrolledAwayFromBottom.value = false
    unseenReplyId.value = null
  }
  emitScrollState(container)
  scheduleResponseAnnotationMarkerUpdate()
  if (nextScrollTop <= EARLIER_MESSAGES_THRESHOLD_PX) {
    requestEarlierMessages()
  }
}

function onScrollToBottomClick(): void {
  enforceBottomState()
  scheduleBottomLock(2)
}

// "Open chat" for this chat while it shows: its newest message, as the ↓ button does.
watch(latestMessageRequest, (request) => {
  if (request?.threadId === props.activeThreadId) void nextTick(onScrollToBottomClick)
})

function onConversationViewportResize(): void {
  const container = conversationListRef.value
  // Responsive gaps and composer height can move the viewport without resizing
  // any message. Rebase layout movement before interpreting upward user scroll.
  if (container) lastScrollMetrics = readScrollMetrics(container)
  if (shouldLockToBottom()) scheduleBottomLock()
  scheduleResponseAnnotationMarkerUpdate()
}

function openImageModal(imageUrl: string): void {
  modalImageUrl.value = toRenderableImageUrl(imageUrl)
}

function closeImageModal(): void {
  modalImageUrl.value = ''
}

onMounted(() => {
  coarsePointerMediaQuery = window.matchMedia('(pointer: coarse)')
  syncCoarsePointerPreference()
  coarsePointerMediaQuery.addEventListener('change', syncCoarsePointerPreference)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('pointerup', onDocumentPointerUp)
  document.addEventListener('pointercancel', onDocumentPointerCancel)
  document.addEventListener('selectionchange', onDocumentSelectionChange)
  document.addEventListener('keydown', onDocumentKeyDown, true)
  window.addEventListener('resize', onConversationViewportResize)
  viewportResizeObserver = new ResizeObserver(onConversationViewportResize)
  if (conversationRootRef.value) viewportResizeObserver.observe(conversationRootRef.value)
})

onBeforeUnmount(() => {
  coarsePointerMediaQuery?.removeEventListener('change', syncCoarsePointerPreference)
  coarsePointerMediaQuery = null
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('pointerup', onDocumentPointerUp)
  document.removeEventListener('pointercancel', onDocumentPointerCancel)
  document.removeEventListener('selectionchange', onDocumentSelectionChange)
  document.removeEventListener('keydown', onDocumentKeyDown, true)
  window.removeEventListener('resize', onConversationViewportResize)
  viewportResizeObserver?.disconnect()
  cancelResponseAnnotationRecording()
  messageMenu.dispose()
  if (responseAnnotationRecordingTimer) clearInterval(responseAnnotationRecordingTimer)
  cancelScheduledResponseSelectionUpdate()
  if (scrollRestoreFrame) {
    cancelAnimationFrame(scrollRestoreFrame)
  }
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
  }
  if (responseAnnotationMarkerFrame) {
    cancelAnimationFrame(responseAnnotationMarkerFrame)
  }
})
</script>

<style scoped>
@reference "tailwindcss";

.conversation-root {
  @apply relative h-full min-h-0 p-0 flex flex-col overflow-y-hidden overflow-x-hidden bg-transparent border-none rounded-none;
  /* Duet's column: about 760 px of conversation, centred. */
  --conversation-readable-width: var(--chat-column-width, 760px);
}

@media (max-width: 639px) {
  .conversation-root {
    --conversation-readable-width: 100%;
  }
}

.response-dictation-status {
  @apply m-0 text-xs;
  color: var(--text-secondary);
}

.conversation-loading {
  @apply m-0 px-3 sm:px-5 text-sm text-zinc-400 text-center py-6 animate-pulse;
}

.conversation-empty {
  @apply m-0 px-3 sm:px-5 text-sm text-zinc-400 text-center py-6;
}

.conversation-list {
  @apply h-full min-h-0 list-none m-0 px-3 sm:px-5 py-0 overflow-y-auto overflow-x-hidden flex flex-col gap-4 sm:gap-5;
  /* The list hears every tap, for a message's actions: iOS would flash it grey on each one. */
  -webkit-tap-highlight-color: transparent;
}

.conversation-history-control {
  @apply sticky top-0 z-10 mx-auto flex w-full justify-center pt-2;
  max-width: var(--conversation-readable-width);
}

.conversation-history-status {
  @apply h-8 rounded-full border px-3 text-xs shadow-sm backdrop-blur;
  @apply inline-flex items-center justify-center gap-2;
  border-color: color-mix(in srgb, var(--border) 82%, transparent);
  background: color-mix(in srgb, var(--surface-elevated) 92%, transparent);
  color: var(--text-secondary);
}

.conversation-history-spinner {
  @apply h-3.5 w-3.5 rounded-full border-2 animate-spin;
  border-color: color-mix(in srgb, currentColor 28%, transparent);
  border-top-color: currentColor;
}

.conversation-item {
  @apply m-0 w-full flex shrink-0;
}

.conversation-item-request {
  @apply justify-center;
}

.conversation-item-request-first {
  margin-top: auto;
}

/*
 * What a started task's chat waits on, pinned above its reply bar as the task's open decision is
 * (TaskOpenQuestion): it never grows past about half the screen above the keyboard, and scrolls.
 */
.pinned-requests {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: var(--chat-column-width, 760px);
  max-height: calc(var(--visual-viewport-height, 100dvh) * 0.55);
  margin: 0 auto 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.pinned-request {
  flex: none;
}

/* A request waiting its turn: what it needs and its subject, on one line; a tap shows it in full. */
.pinned-request-line {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 15px;
  line-height: 20px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

html[data-theme='dark'] .pinned-request-line {
  box-shadow: none;
}

.pinned-request-kind {
  flex: none;
  color: var(--status-attention);
  font-weight: 600;
}

.pinned-request-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pinned-request-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.pinned-request-line:active {
  background: var(--surface-hover);
}

.pinned-request-line:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* A short command leaves room for the chat; a long one scrolls in its box. */
.pinned-requests :deep(.approval-code-text) {
  max-height: 8.5em;
}

.pinned-question {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

html[data-theme='dark'] .pinned-question {
  box-shadow: none;
}

.pinned-question-kind {
  margin: 0;
  color: var(--status-attention);
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

.conversation-item-overlay {
  @apply justify-start;
}

.message-row {
  @apply relative w-full mx-auto flex;
  max-width: var(--conversation-readable-width);
}

.message-row[data-role='user'] {
  @apply justify-end;
}

.message-row[data-role='assistant'],
.message-row[data-role='system'] {
  @apply justify-start;
}

.conversation-bottom-anchor {
  @apply h-px;
}

.scroll-bottom-button {
  @apply absolute z-30 left-1/2 -translate-x-1/2 bottom-2 h-8 w-8 rounded-full border border-zinc-300 bg-white text-zinc-700 flex items-center justify-center shadow-sm transition-colors hover:bg-zinc-50 hover:text-zinc-900;
}

.scroll-bottom-button-icon {
  @apply h-4 w-4;
}

.scroll-bottom-button-enter-active,
.scroll-bottom-button-leave-active {
  transition: opacity 150ms ease-in-out;
}

.scroll-bottom-button-enter-from,
.scroll-bottom-button-leave-to {
  opacity: 0;
}

.message-stack {
  @apply flex flex-col w-full;
}

.request-card {
  @apply min-w-0 w-full rounded-xl border px-3 sm:px-4 py-3 flex flex-col gap-2;
  border-color: color-mix(in srgb, var(--border-strong) 60%, #d97706);
  background: var(--surface-elevated);
  max-width: var(--conversation-readable-width);
}

.request-title {
  @apply m-0 text-sm leading-5 font-semibold;
  color: var(--text-primary);
}

.request-meta {
  @apply m-0 text-xs leading-4;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.request-reason {
  @apply m-0 text-sm leading-5 whitespace-pre-wrap;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.request-command {
  @apply m-0 max-h-48 overflow-auto rounded-lg p-3 text-xs leading-5 whitespace-pre-wrap;
  color: var(--text-primary);
  background: var(--surface-muted);
  overflow-wrap: anywhere;
}

.request-decisions {
  @apply m-0 min-w-0 border-0 p-0;
}

.request-actions {
  @apply flex flex-wrap gap-1.5 sm:gap-2;
}

.request-button {
  @apply min-h-9 rounded-md border px-3 py-1.5 text-xs transition disabled:opacity-60;
  border-color: var(--border-strong);
  background: var(--surface-elevated);
  color: var(--text-primary);
}

.request-button-primary {
  border-color: var(--text-primary);
  background: var(--text-primary);
  color: var(--surface-elevated);
}

@media (max-width: 640px), (pointer: coarse) {
  .request-button { min-height: 44px; }
}



.live-overlay-inline {
  @apply w-full px-0 py-0 flex flex-col gap-1;
  max-width: var(--conversation-readable-width);
}

@keyframes live-dot-bounce {
  0%, 60%, 100% {
    transform: translateY(0);
    opacity: 0.4;
  }
  30% {
    transform: translateY(-4px);
    opacity: 1;
  }
}

.live-overlay-reasoning-details {
  @apply min-w-0 pl-4;
}

.live-overlay-reasoning-summary {
  @apply flex min-w-0 cursor-pointer items-baseline gap-2 text-sm leading-5 text-zinc-500;
}

.live-overlay-reasoning-title {
  @apply shrink-0 text-xs font-medium uppercase tracking-normal text-zinc-400;
}

.live-overlay-reasoning-preview {
  @apply min-w-0 truncate italic;
}

.live-overlay-reasoning {
  @apply mt-2 mb-0 text-sm leading-5 text-zinc-400 italic whitespace-pre-wrap;
}

.live-overlay-error {
  @apply m-0 text-sm leading-5 text-rose-600 whitespace-pre-wrap;
}

.message-body {
  @apply flex flex-col max-w-full;
  width: fit-content;
}

.message-body[data-role='assistant'],
.message-body[data-role='system'] {
  @apply w-full;
}

.message-body[data-role='user'] {
  @apply ml-auto items-end;
  align-self: flex-end;
  width: max-content;
  /* The bubble's cap sits here, against the full-width row: on the bubble, 85% of this
     shrink-to-fit box made every bubble narrower than its own text ("h" over "i"). */
  max-width: min(85%, 600px);
}

.message-image-list {
  @apply list-none m-0 mb-2 p-0 flex flex-wrap gap-2;
}

.message-image-list[data-role='user'] {
  @apply ml-auto justify-end;
}

.message-image-item {
  @apply m-0;
}

.message-image-button {
  @apply block rounded-xl overflow-hidden border border-slate-300 bg-white p-0 transition hover:border-slate-400;
}

.message-image-preview {
  @apply block w-16 h-16 object-cover;
}

.message-file-attachments {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.message-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-xs text-zinc-600;
}

.message-file-chip-icon {
  @apply text-[10px] leading-none;
}

.message-file-chip-name {
  @apply truncate max-w-40 font-mono;
}

.message-thread-references {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.message-thread-reference-chip {
  @apply inline-flex max-w-52 items-center gap-1 rounded-md border px-2 py-0.5 text-xs no-underline transition-colors;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.message-thread-reference-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.message-thread-reference-icon {
  @apply h-3 w-3 shrink-0;
}

.message-thread-reference-name {
  @apply truncate;
}

.message-response-annotations {
  @apply mb-2 w-fit max-w-full rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-700;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.message-response-annotations-summary {
  @apply flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium;
}

.message-response-annotations-summary::-webkit-details-marker {
  display: none;
}

.message-response-annotations-icon {
  @apply h-3.5 w-3.5 shrink-0 text-zinc-500;
  color: var(--text-tertiary);
}

.message-response-annotations-list {
  @apply flex max-h-56 max-w-[min(28rem,80vw)] flex-col gap-2 overflow-y-auto border-t border-zinc-200 px-2.5 py-2;
  border-color: var(--border-soft);
}

.message-response-annotation {
  @apply m-0 border-l-2 border-zinc-300 pl-2 text-xs;
  border-color: var(--border-strong);
}

.message-response-annotation-quote {
  @apply m-0 line-clamp-3 whitespace-pre-wrap text-zinc-600;
  color: var(--text-secondary);
}

.message-response-annotation-comment {
  @apply mt-1 mb-0 font-medium whitespace-pre-wrap text-zinc-800;
  color: var(--text-primary);
}

:global(.response-selection-toolbar) {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  width: auto !important;
  min-width: 0 !important;
  gap: 0 !important;
  padding: 0.25rem !important;
  border: 1px solid var(--border-soft);
  background: color-mix(in srgb, var(--surface-elevated) 94%, transparent) !important;
  color: var(--text-primary) !important;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16) !important;
  backdrop-filter: blur(10px);
}

:global(.response-selection-toolbar-button) {
  height: 1.875rem !important;
  gap: 0.375rem !important;
  padding-inline: 0.625rem !important;
  color: var(--text-primary) !important;
}

:global(.response-selection-toolbar-dismiss) {
  width: 1.875rem !important;
  height: 1.875rem !important;
  margin-left: 0.125rem;
  color: var(--text-secondary) !important;
}

:global(.response-selection-toolbar-dismiss:hover) {
  color: var(--text-primary) !important;
}

.response-selection-dock {
  position: absolute;
  z-index: 35;
  left: 50%;
  bottom: 0.625rem;
  display: flex;
  align-items: center;
  width: calc(100% - 1rem);
  max-width: 26rem;
  min-height: 3.25rem;
  gap: 0.375rem;
  padding: 0.25rem;
  border: 1px solid var(--border-soft);
  border-radius: 0.875rem;
  background: color-mix(in srgb, var(--surface-elevated) 95%, transparent);
  color: var(--text-primary);
  box-shadow: 0 16px 38px rgba(15, 23, 42, 0.2);
  backdrop-filter: blur(12px);
  transform: translateX(-50%);
}

.response-selection-dock-label {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 0.375rem;
  padding-left: 0.625rem;
  color: var(--text-secondary);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
}

.response-selection-dock-label svg {
  width: 1rem;
  height: 1rem;
  flex: none;
}

.response-selection-dock-speak,
.response-selection-dock-add,
.response-selection-dock-dismiss {
  min-height: 2.75rem !important;
  touch-action: manipulation;
}

.response-selection-dock-add {
  padding-inline: 0.875rem !important;
}

/* With voice available the two actions share the dock as large touch targets. */
.response-selection-dock-speak,
.response-selection-dock-speak + .response-selection-dock-add {
  flex: 1;
}

.response-selection-dock-speak {
  gap: 0.375rem !important;
}

.response-selection-dock-speak svg {
  width: 1rem;
  height: 1rem;
}

.response-selection-dock-dismiss {
  width: 2.75rem !important;
  color: var(--text-secondary) !important;
}

.response-selection-dock-enter-active,
.response-selection-dock-leave-active {
  transition: opacity 140ms ease, transform 140ms ease;
}

.response-selection-dock-enter-from,
.response-selection-dock-leave-to {
  opacity: 0;
  transform: translate(-50%, 0.375rem);
}

:global(.response-annotation-popover) {
  width: min(22rem, calc(100vw - 1rem)) !important;
  padding: 0.75rem !important;
  border: 1px solid var(--border-soft);
  background: var(--surface-elevated) !important;
  color: var(--text-primary) !important;
  box-shadow: 0 16px 38px rgba(15, 23, 42, 0.2) !important;
}

:global(.response-annotation-popover--compact) {
  width: min(26rem, calc(100vw - 1rem)) !important;
  max-height: calc(100dvh - 1rem) !important;
  padding: 0.75rem !important;
}

:global(.response-annotation-popover--compact .response-annotation-input) {
  min-height: 4.5rem !important;
  font-size: 1rem !important;
  resize: none;
}

:global(.response-annotation-popover--compact .response-annotation-actions button) {
  min-height: 2.75rem;
}

:global(.response-annotation-popover--compact .response-annotation-voice) {
  min-height: 3.25rem;
}

:global(.response-annotation-form) {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

:global(.response-annotation-heading) {
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 600;
}

:global(.response-annotation-quote) {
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

:global(.response-annotation-input) {
  min-height: 5rem !important;
  resize: vertical;
  border-color: var(--border-strong) !important;
  background: var(--content-bg) !important;
  color: var(--text-primary) !important;
  font-size: 0.875rem !important;
}

:global(.response-annotation-actions) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem;
}

:global(.response-annotation-actions-leading),
:global(.response-annotation-actions-trailing) {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

:global(.response-annotation-actions-leading) {
  min-width: 0;
}

:global(.response-annotation-actions-trailing) {
  margin-left: auto;
}

:global(.response-annotation-delete) {
  color: #dc2626 !important;
}

:global(.response-annotation-delete:hover) {
  background: color-mix(in srgb, #ef4444 10%, transparent) !important;
  color: #b91c1c !important;
}

:global(.response-annotation-mic) {
  gap: 0.375rem !important;
}

:global(.response-annotation-mic-icon) {
  width: 1rem;
  height: 1rem;
}

/* Dictation in progress: what is happening, that the microphone hears, and how to stop. */
:global(.response-annotation-voice) {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.5rem;
  padding: 0.25rem 0.25rem 0.25rem 0.625rem;
  border-radius: 0.625rem;
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-size: 0.8125rem;
}

:global(.response-annotation-voice.is-recording) {
  background: color-mix(in srgb, #ef4444 9%, transparent);
  color: #b91c1c;
}

:global(.response-annotation-voice-dot) {
  width: 0.5rem;
  height: 0.5rem;
  flex: none;
  border-radius: 9999px;
  background: #dc2626;
  animation: response-annotation-pulse 1.2s ease-in-out infinite;
}

:global(.response-annotation-voice-text) {
  font-weight: 500;
  white-space: nowrap;
}

:global(.response-annotation-voice-time) {
  margin-left: 0.25rem;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  opacity: 0.8;
}

:global(.response-annotation-voice-level) {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 1rem;
}

:global(.response-annotation-voice-level span) {
  width: 3px;
  height: 100%;
  border-radius: 9999px;
  background: currentColor;
  transition: transform 90ms linear;
}

:global(.response-annotation-voice-stop) {
  margin-left: auto;
  gap: 0.375rem !important;
  border-color: color-mix(in srgb, #dc2626 35%, transparent) !important;
  color: #b91c1c !important;
}

:global(.response-annotation-popover--compact .response-annotation-voice-stop) {
  min-height: 2.75rem;
  padding-inline: 1rem !important;
}

:global(.response-annotation-stop-icon) {
  width: 0.625rem;
  height: 0.625rem;
  border-radius: 2px;
  background: currentColor;
}

@keyframes response-annotation-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

@media (prefers-reduced-motion: reduce) {
  :global(.response-annotation-voice-dot) { animation: none; }
}

:global(.response-annotation-mic-spinner) {
  width: 0.875rem;
  height: 0.875rem;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 9999px;
  animation: response-annotation-spin 700ms linear infinite;
}

@keyframes response-annotation-spin {
  to {
    transform: rotate(360deg);
  }
}

:global(.response-annotation-marker-layer) {
  position: fixed;
  inset: 0;
  z-index: 40;
  pointer-events: none;
}

:global(.response-annotation-marker) {
  position: absolute;
  width: 25px;
  height: 25px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #0285ff;
  cursor: pointer;
  pointer-events: auto;
  transform: translate(-50%, -50%);
  transition: transform 120ms ease;
}

:global(.response-annotation-marker.is-selected) {
  transform: translate(-50%, -50%) scale(1.08);
}

:global(.response-annotation-marker:focus-visible) {
  border-radius: 9999px;
  outline: 2px solid var(--focus-ring, #60a5fa);
  outline-offset: 2px;
}

:global(.response-annotation-marker-shape) {
  position: absolute;
  inset: 0;
  width: 26px;
  height: 25px;
}

:global(.response-annotation-marker-label) {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: white;
  font-family: var(--font-sans);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  transform: translate(-0.5px, -0.5px);
}

:global(.response-annotation-marker-preview) {
  position: absolute;
  z-index: 1;
  max-width: min(294px, calc(100vw - 32px));
  height: 32px;
  overflow: hidden;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border-soft);
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--surface-elevated) 92%, transparent);
  color: var(--text-primary);
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.18);
  font-size: 0.875rem;
  line-height: 1.25rem;
  text-overflow: ellipsis;
  white-space: nowrap;
  backdrop-filter: blur(8px);
}

.message-card {
  @apply w-full max-w-full px-0 py-0 bg-transparent border-none rounded-none;
}

.message-text-flow {
  @apply flex flex-col gap-2;
}

.message-text {
  @apply m-0 text-sm leading-relaxed whitespace-pre-wrap text-slate-800;
}

.message-markdown-content {
  @apply break-words;
  overflow-wrap: anywhere;
}

.message-markdown-content :deep(*) {
  overflow-wrap: anywhere;
  word-break: break-word;
}

.message-markdown-content :deep(:first-child) {
  margin-top: 0;
}

.message-markdown-content :deep(:last-child) {
  margin-bottom: 0;
}

.message-tool-summary {
  @apply m-0 text-sm leading-relaxed text-zinc-600 flex items-center gap-2;
}

.message-tool-summary::before {
  content: '';
  @apply inline-block h-1.5 w-1.5 rounded-full bg-zinc-400 shrink-0;
}

.message-tool-summary--active {
  @apply text-zinc-700;
}

.message-tool-summary--active::before {
  @apply bg-emerald-500;
  animation: live-dot-bounce 1.4s ease-in-out infinite;
}

.tool-call-row {
  @apply grid min-w-0 items-center gap-x-2 gap-y-1 rounded-md border px-2.5 py-1.5 text-xs;
  grid-template-columns: auto minmax(0, auto) minmax(0, 1fr) auto;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.tool-call-dot {
  @apply h-1.5 w-1.5 shrink-0 rounded-full;
  background: var(--text-tertiary);
}

.tool-call-row--active .tool-call-dot {
  @apply bg-emerald-500;
  animation: live-dot-bounce 1.4s ease-in-out infinite;
}

.tool-call-row--failed {
  border-color: color-mix(in srgb, var(--destructive) 28%, var(--border-soft));
  background: color-mix(in srgb, var(--destructive) 8%, var(--surface-muted));
  color: var(--destructive);
}

.tool-call-row--failed .tool-call-dot {
  background: var(--destructive);
}

.tool-call-label {
  @apply min-w-0 truncate font-medium;
  color: var(--text-primary);
}

.tool-call-meta {
  @apply flex min-w-0 items-center overflow-hidden;
  grid-column: 3;
}

.tool-call-detail {
  @apply min-w-0 truncate;
  color: var(--text-tertiary);
}

.tool-call-detail::before,
.tool-call-progress::before {
  content: '\00b7';
  @apply mr-2;
  color: var(--border-strong);
}

.tool-call-progress {
  @apply min-w-0 truncate;
  color: var(--text-tertiary);
}

.tool-call-status {
  @apply shrink-0 text-[11px] font-medium uppercase tracking-normal;
  grid-column: 4;
  color: var(--text-tertiary);
}

.tool-call-row--active .tool-call-status {
  @apply text-emerald-600;
}

.tool-call-row--failed .tool-call-status {
  color: var(--destructive);
}

.tool-call-row--warning {
  border-color: color-mix(in srgb, #d97706 30%, var(--border-soft));
  background: color-mix(in srgb, #d97706 8%, var(--surface-muted));
  color: var(--text-secondary);
}

.tool-call-row--warning .tool-call-dot {
  background: #d97706;
}

.tool-call-row--warning .tool-call-status {
  color: #b45309;
}

html[data-theme='dark'] .tool-call-row--warning .tool-call-dot {
  background: var(--status-attention);
}

html[data-theme='dark'] .tool-call-row--warning .tool-call-status {
  color: var(--status-attention);
}

.tool-call-description {
  @apply col-start-2 col-end-5 m-0 whitespace-normal leading-relaxed;
  color: var(--text-secondary);
}

.message-markdown-content :deep(pre) {
  @apply max-w-full rounded-lg bg-zinc-900 text-zinc-200 px-3.5 py-3 text-xs font-mono overflow-x-auto my-4 sm:my-3 sm:px-4;
  overflow-wrap: normal;
  word-break: normal;
  -webkit-overflow-scrolling: touch;
}

.message-markdown-content :deep(code) {
  @apply rounded-md border border-slate-200 bg-slate-100/60 px-1.5 py-0.5 text-[0.875em] leading-[1.4] text-slate-900 font-mono;
}

.message-markdown-content :deep(code)::before {
  content: '' !important;
}

.message-markdown-content :deep(code)::after {
  content: '' !important;
}

.message-markdown-content :deep(pre code) {
  @apply border-none bg-transparent p-0 text-inherit rounded-none;
  white-space: pre;
}

.message-markdown-content :deep(img) {
  @apply w-auto h-auto max-w-full sm:max-w-[min(560px,85vw)] max-h-[min(460px,62vh)] object-contain bg-white rounded-xl border border-slate-300;
}

.message-raw-details {
  @apply mt-3 border-t border-slate-200/70 pt-3;
}

.message-raw-summary {
  @apply cursor-pointer text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500;
}

.message-raw-payload {
  @apply mt-3 overflow-x-auto rounded-xl bg-slate-100/80 px-3 py-3 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap break-words;
}

.message-stack[data-role='user'] {
  @apply items-end;
}

.message-stack[data-role='assistant'],
.message-stack[data-role='system'] {
  @apply items-start;
}

.message-card[data-role='user'] {
  width: max-content;
  max-width: 100%;
  margin-left: auto;
  align-self: flex-end;
  padding: 10px 16px;
  border-radius: var(--radius-bubble);
  background: var(--bubble-user-bg);
  color: var(--bubble-user-fg);
}

.message-delivery-status {
  @apply mt-1 mb-0 inline-flex items-center gap-1.5 pr-1 text-[11px] leading-4 text-zinc-500;
}

.message-delivery-dot {
  @apply h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400;
}

.message-delivery-status[data-state='pending'] .message-delivery-dot {
  animation: live-dot-bounce 1.4s ease-in-out infinite;
}

.message-delivery-status[data-state='sent'] {
  @apply text-emerald-600;
}

.message-delivery-status[data-state='sent'] .message-delivery-dot {
  @apply bg-emerald-500;
}

.message-delivery-status[data-state='failed'] {
  @apply text-rose-600;
}

.message-delivery-status[data-state='failed'] .message-delivery-dot {
  @apply bg-rose-500;
}

.message-card[data-role='assistant'],
.message-card[data-role='system'] {
  @apply px-0 py-0 bg-transparent border-none rounded-none;
}

.conversation-item[data-message-type='worked'] .message-stack,
.conversation-item[data-message-type='worked'] .message-body,
.conversation-item[data-message-type='worked'] .message-card,
.conversation-item[data-message-type='commandExecution'] .message-stack,
.conversation-item[data-message-type='commandExecution'] .message-body,
.conversation-item[data-message-type='commandExecution'] .message-card {
  @apply w-full max-w-full;
}

.worked-separator-wrap {
  @apply w-full flex flex-col gap-0;
}

.worked-separator {
  @apply w-full flex items-center gap-3 bg-transparent border-none p-0;
}

.worked-separator-line {
  @apply h-px bg-zinc-300/80 flex-1;
}

.worked-separator-text {
  @apply m-0 text-sm leading-relaxed font-normal text-slate-800;
}

.command-card {
  @apply w-full;
}

.image-modal-backdrop {
  @apply fixed inset-0 z-50 bg-black/40 p-2 sm:p-6 flex items-center justify-center;
}

.image-modal-content {
  @apply relative max-w-[min(92vw,1100px)] max-h-[92vh];
}

.image-modal-close {
  @apply absolute top-2 right-2 z-10 w-10 h-10 rounded-full bg-white/90 text-slate-900 border border-slate-300 flex items-center justify-center;
}

.image-modal-image {
  @apply block max-w-full max-h-[90vh] rounded-2xl shadow-2xl bg-white;
}

.icon-svg {
  @apply w-5 h-5;
}

.message-actions {
  display: flex;
  margin-top: 2px;
}

.message-actions[data-role='user'] {
  justify-content: flex-end;
}

.message-actions[data-role='assistant'] {
  margin-left: -6px;
}

/* Wider screens show the "⋯" on hover; it stays reachable by keyboard and while its menu is open. */
@media (hover: hover) and (min-width: 768px) {
  .message-actions {
    opacity: 0;
    transition: opacity 120ms ease;
  }

  .message-row:hover .message-actions,
  .message-actions:focus-within,
  .message-actions:has([data-state='open']) {
    opacity: 1;
  }
}

.continue-chat-dialog-overlay {
  @apply fixed inset-0 z-[80];
  background: var(--overlay);
}

.continue-chat-dialog {
  @apply fixed left-1/2 top-1/2 z-[81] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-4 shadow-2xl outline-none sm:p-5;
  border-color: var(--border-soft);
  background: var(--surface-elevated);
  color: var(--text-primary);
}

.continue-chat-dialog-header {
  @apply flex flex-col gap-1;
}

.continue-chat-dialog-title {
  @apply text-base font-semibold leading-6;
  color: var(--text-primary);
}

.continue-chat-dialog-description {
  @apply text-sm leading-5;
  color: var(--text-tertiary);
}

.continue-chat-options {
  @apply mt-4 flex flex-col gap-1;
}

.continue-chat-option {
  @apply h-auto w-full justify-start gap-3 whitespace-normal rounded-xl px-3 py-2.5 text-left;
  color: var(--text-primary) !important;
}

.continue-chat-option:hover,
.continue-chat-option:focus-visible {
  background: var(--surface-hover) !important;
}

.continue-chat-option-icon {
  @apply h-4 w-4 shrink-0;
  color: var(--text-tertiary);
}

.continue-chat-option-copy {
  @apply flex min-w-0 flex-1 flex-col gap-0.5;
}

.continue-chat-option-label {
  @apply text-sm font-medium leading-5;
  color: var(--text-primary);
}

.continue-chat-option-description {
  @apply text-xs font-normal leading-4;
  color: var(--text-tertiary);
}

.copy-notice {
  position: absolute;
  z-index: 40;
  left: 50%;
  bottom: 12px;
  margin: 0;
  padding: 8px 16px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
  font-size: 0.875rem;
  backdrop-filter: blur(16px);
  transform: translateX(-50%);
}

.copy-notice-enter-active,
.copy-notice-leave-active {
  transition: opacity 160ms ease;
}

.copy-notice-enter-from,
.copy-notice-leave-to {
  opacity: 0;
}

/* Claude Duet's conversation, at every width. */
.message-card[data-role='user'] .message-markdown-content {
  color: var(--bubble-user-fg);
  font-size: 1rem;
  line-height: 1.45;
}

.message-card[data-role='user'] .message-markdown-content :deep(*) {
  color: inherit;
}

/* Duet's reply pitch: 16 px type on about 23 px lines, the same as Jo's bubbles. */
.message-card[data-role='assistant'] .message-markdown-content,
.message-card[data-role='system'] .message-markdown-content {
  color: var(--text-primary);
  font-size: 1rem;
  line-height: 1.45;
}

.message-card .message-markdown-content :deep(p) {
  margin: 0 0 0.75em;
}

/* No line ends on a lone word, as Duet keeps a reply's last two words together. */
.message-card .message-markdown-content :deep(:is(p, li, blockquote)) {
  text-wrap: pretty;
}

.message-card .message-markdown-content :deep(:is(ul, ol)) {
  margin: 0 0 0.75em;
  padding-left: 1.35em;
}

.message-card .message-markdown-content :deep(li) {
  margin: 0.3em 0;
  padding-left: 0.15em;
}

/* Duet's list numbers: grey and semibold, lined up by their stops. */
.message-card .message-markdown-content :deep(li::marker) {
  color: var(--text-secondary);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.message-card .message-markdown-content :deep(:is(h1, h2, h3, h4)) {
  margin: 1.1em 0 0.5em;
  color: var(--text-primary);
  font-weight: 600;
  line-height: 1.3;
}

.message-card .message-markdown-content :deep(h1) { font-size: 1.25em; }
.message-card .message-markdown-content :deep(h2) { font-size: 1.15em; }
.message-card .message-markdown-content :deep(:is(h3, h4)) { font-size: 1.05em; }

.message-card .message-markdown-content :deep(strong) {
  color: inherit;
  font-weight: 600;
}

.message-card .message-markdown-content :deep(a) {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, currentColor 45%, transparent);
  text-underline-offset: 3px;
}

.message-card .message-markdown-content :deep(:not(pre) > code) {
  padding: 0.12em 0.38em;
  border: 0;
  border-radius: 6px;
  background: var(--code-inline-bg);
  color: var(--text-primary);
  font-size: 0.875em;
  font-weight: 450;
}

.message-card[data-role='user'] .message-markdown-content :deep(:not(pre) > code) {
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit;
}

.message-card .message-markdown-content :deep(blockquote) {
  margin: 0 0 0.75em;
  padding-left: 0.9em;
  border-left: 3px solid var(--border-strong);
  color: var(--text-secondary);
  font-style: normal;
}

/*
 * The conversation look, for a channel's chat or a task's own chat: each of Claude's replies sits in
 * a grey card that hugs its words, 16 px from the screen's edges, as in Duet; replies of one turn
 * stack 4 px apart. The work log, task rows and notes, the greeting, file cards and the "New" line
 * stay outside the cards.
 */
.conversation-root[data-look='conversation'] .message-card[data-role='assistant'] > [data-response-selection-surface] {
  width: fit-content;
  max-width: 100%;
  padding: 12px 15px;
  border-radius: 18px;
  background: var(--bubble-assistant-bg);
  /* White on cream needs an edge; grey on black doesn't, as the pinned cards above the reply bar. */
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

html[data-theme='dark'] .conversation-root[data-look='conversation'] .message-card[data-role='assistant'] > [data-response-selection-surface] {
  box-shadow: none;
}

/* The card's padding is the only space around its words: its first and last blocks lose their outer margins. */
.conversation-root[data-look='conversation'] .message-card[data-role='assistant'] > [data-response-selection-surface] > :deep(:first-child),
.conversation-root[data-look='conversation'] .message-card[data-role='assistant'] > [data-response-selection-surface] > :deep(:is(ul, ol):first-child > li:first-child) {
  margin-top: 0;
}

.conversation-root[data-look='conversation'] .message-card[data-role='assistant'] > [data-response-selection-surface] > :deep(:last-child),
.conversation-root[data-look='conversation'] .message-card[data-role='assistant'] > [data-response-selection-surface] > :deep(:is(ul, ol):last-child > li:last-child) {
  margin-bottom: 0;
}

.conversation-root[data-look='conversation'] .conversation-item:has([data-response-selection-surface]) + .conversation-item:has([data-response-selection-surface]) {
  margin-top: -12px;
}

@media (min-width: 640px) {
  .conversation-root[data-look='conversation'] .conversation-item:has([data-response-selection-surface]) + .conversation-item:has([data-response-selection-surface]) {
    margin-top: -16px;
  }
}

.message-delivery-status {
  font-size: 0.75rem;
}

/* Centred under the header, floating over the feed as Duet's status chip does. */
.conversation-status-chip {
  position: absolute;
  top: calc(var(--phone-header-space, 0px) + 8px);
  left: 50%;
  z-index: 12;
  max-width: min(calc(100% - 96px), 320px);
  margin: 0;
  overflow: hidden;
  padding: 4px 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-elevated);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
  font-size: 0.8125rem;
  font-weight: 560;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateX(-50%);
  pointer-events: none;
}

.status-chip-enter-active,
.status-chip-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.status-chip-enter-from,
.status-chip-leave-to {
  opacity: 0;
  transform: translate(-50%, -4px);
}

@media (prefers-reduced-motion: reduce) {
  .status-chip-enter-active,
  .status-chip-leave-active {
    transition: none;
  }
}

/* Files a turn made, 8px under its reply as Duet's file cards. */
.made-cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}

.message-markdown-content :deep(img) {
  cursor: zoom-in;
}

/* The answers a reply offers, under it as in Duet. */
.reply-choices {
  margin-top: 4px;
}

.conversation-root .scroll-bottom-button {
  width: 40px;
  height: 40px;
  border: 0;
  background: var(--float-bg);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
  backdrop-filter: blur(16px);
}

.conversation-root .scroll-bottom-button:hover {
  background: var(--float-bg);
  color: var(--text-primary);
}

.scroll-bottom-button-icon {
  width: 20px;
  height: 20px;
}

.todo-origin-item {
  justify-content: center;
}

/* What a screen shows above the transcript, such as a started task's details. */
.conversation-before-item {
  width: 100%;
  max-width: var(--conversation-readable-width);
  flex-direction: column;
  margin: 0 auto;
}

.conversation-before-item.is-empty {
  margin-bottom: 16px;
  color: var(--text-primary);
  font-size: 1rem;
  text-align: left;
}

.todo-origin {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(100%, var(--conversation-readable-width));
  min-height: 34px;
  margin: 8px auto 0;
  padding: 0 14px 0 11px;
  border: 1px solid var(--border-subtle, var(--border-strong));
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  font-size: 0.875rem;
  line-height: 1.3;
}

.todo-origin:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.todo-origin:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-origin-icon {
  flex: none;
  width: 16px;
  height: 16px;
}

.todo-origin-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Duet's orange dot: a reply or the "New" line is below. */
.scroll-bottom-button-dot {
  position: absolute;
  top: 0;
  right: 0;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--status-unread, var(--brand));
  box-shadow: 0 0 0 2px var(--content-bg);
}

/* Phones only: touch gestures and screen-edge placement. */
@media (max-width: 767px) {
  .conversation-list {
    padding-left: 16px;
    padding-right: 16px;
  }

  /* At the bottom right above the reply bar, as in Duet, clear of the live activity pill in the middle. */
  .conversation-root .scroll-bottom-button {
    right: 16px;
    bottom: 10px;
    left: auto;
    width: 44px;
    height: 44px;
    translate: none;
  }

  .copy-notice {
    bottom: 68px;
  }
}

.cmd-row {
  @apply w-full flex items-center gap-2 px-3 py-1.5 rounded-lg border border-zinc-200 bg-zinc-50 cursor-pointer transition text-left hover:bg-zinc-100;
}

.cmd-row.cmd-expanded {
  @apply rounded-b-none border-b-0;
}

.cmd-chevron {
  @apply text-[10px] text-zinc-400 transition-transform duration-150 flex-shrink-0;
}

.cmd-chevron-open {
  transform: rotate(90deg);
}

.cmd-label {
  @apply flex-1 min-w-0 truncate text-xs font-mono text-zinc-700;
}

.cmd-status {
  @apply text-[11px] font-medium flex-shrink-0 ml-auto;
}

.cmd-status-running .cmd-status {
  @apply text-amber-600 animate-pulse;
}

.cmd-status-ok .cmd-status {
  @apply text-emerald-600;
}

.cmd-status-error .cmd-status {
  @apply text-rose-600;
}

.cmd-output-wrap {
  @apply rounded-b-lg bg-zinc-900;
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 300ms ease-out, border-color 300ms ease-out;
  border: 1px solid transparent;
  border-top: none;
}

.cmd-output-wrap.cmd-output-visible {
  grid-template-rows: 1fr;
  border-color: #e4e4e7;
}

.cmd-output-wrap.cmd-output-collapsing {
  grid-template-rows: 1fr;
  border-color: #e4e4e7;
}

.cmd-output-inner {
  overflow: hidden;
  min-height: 0;
}

.cmd-output {
  @apply m-0 px-3 py-2 text-xs font-mono text-zinc-200 whitespace-pre-wrap break-words max-h-60 overflow-y-auto;
}
</style>
