<template>
  <DesktopLayout :is-sidebar-collapsed="isSidebarCollapsed" @close-sidebar="setSidebarCollapsed(true)">
    <template #sidebar>
      <section class="sidebar-root">
        <SidebarThreadControls
          v-if="!isSidebarCollapsed"
          class="sidebar-thread-controls-host"
          :is-sidebar-collapsed="isSidebarCollapsed"
          :show-new-thread-button="false"
          @toggle-sidebar="setSidebarCollapsed(!isSidebarCollapsed)"
          @start-new-thread="onStartNewThreadFromToolbar"
        />

        <nav v-if="!isSidebarCollapsed" class="sidebar-primary-nav" aria-label="Primary">
          <button class="sidebar-primary-link" type="button" @click="onStartNewThreadFromToolbar">
            <IconTablerFilePencil class="sidebar-primary-link-icon" />
            <span>New chat</span>
          </button>
          <button
            class="sidebar-primary-link"
            :class="{ 'is-active': isBoardsRoute }"
            type="button"
            :title="`Project boards (${boardShortcutLabel})`"
            aria-keyshortcuts="Meta+B Control+B"
            @click="openBoardsHub"
          >
            <SquareKanban class="sidebar-primary-link-icon" />
            <span>Project boards</span>
            <span v-if="!isMobile" class="sidebar-primary-shortcut" aria-hidden="true">{{ boardShortcutLabel }}</span>
            <span v-if="projectBoardNeedsInputCount" class="sidebar-primary-count is-attention">
              {{ projectBoardNeedsInputCount }}
            </span>
          </button>
        </nav>

        <SidebarThreadTree :groups="sidebarProjectGroups" :board-threads="boardThreads" :project-display-name-by-id="projectDisplayNameById"
          v-if="!isSidebarCollapsed"
          :pinned-thread-ids="pinnedThreadIds"
          :waiting-thread-ids="waitingThreadIds"
          :selected-thread-id="selectedThreadId" :is-loading="isLoadingThreads"
          search-query=""
          :show-shortcut-hints="isCommandKeyHeld"
          @select="onSelectThread"
          @shortcut-threads-change="onShortcutThreadsChange"
          @set-thread-pinned="updatePinnedThread"
          @set-pinned-threads-order="reorderPinnedThreads"
          @archive="onArchiveThread" @rename-thread="onRenameThread" @start-new-thread="onStartNewThread" @rename-project="onRenameProject"
          @remove-project="onRemoveProject" @reorder-project="onReorderProject"
          @reorder-thread="onReorderThread" />

        <div v-if="!isSidebarCollapsed" class="sidebar-bottom-stack">
          <section class="sidebar-tools" aria-label="Sidebar tools">
            <button
              class="sidebar-tools-toggle"
              type="button"
              :aria-expanded="isSidebarToolsOpen"
              @click="toggleSidebarTools"
            >
              <span>Tools</span>
              <IconTablerChevronDown class="sidebar-tools-toggle-icon" :data-open="isSidebarToolsOpen" />
            </button>

            <div v-if="isSidebarToolsOpen" class="sidebar-tools-panel">
              <button
                class="sidebar-primary-link"
                :class="{ 'is-active': isChatSearchOpen }"
                type="button"
                :aria-pressed="isChatSearchOpen"
                @click="openChatSearch"
              >
                <IconTablerSearch class="sidebar-primary-link-icon" />
                <span>Search</span>
                <span v-if="!isMobile" class="sidebar-primary-shortcut">{{ chatSearchShortcutLabel }}</span>
              </button>

              <button
                class="sidebar-primary-link"
                :class="{ 'is-active': isScheduledRoute }"
                type="button"
                @click="openScheduledHub"
              >
                <CalendarClock class="sidebar-primary-link-icon" />
                <span>Scheduled tasks</span>
                <span v-if="automationUnreadRunCount" class="sidebar-primary-count">
                  {{ automationUnreadRunCount }}
                </span>
              </button>

              <button
                class="sidebar-primary-link"
                :class="{ 'is-active': isSkillsRoute }"
                type="button"
                @click="openSkillsHub"
              >
                <IconTablerPuzzle class="sidebar-primary-link-icon" />
                <span>Skills Hub</span>
              </button>

              <button
                class="sidebar-primary-link"
                :class="{ 'is-active': isMcpRoute }"
                type="button"
                @click="openMcpHub"
              >
                <IconTablerPlug class="sidebar-primary-link-icon" />
                <span>MCPs</span>
              </button>

              <button
                class="sidebar-primary-link"
                :class="{ 'is-active': isPluginsRoute }"
                type="button"
                @click="openPluginsHub"
              >
                <Blocks class="sidebar-primary-link-icon" />
                <span>Plugins</span>
              </button>

              <div class="sidebar-tools-settings">
                <span class="sidebar-tools-settings-label">Settings</span>
                <AppearanceSetting :model-value="themePreference" @update:model-value="setThemePreference" />
                <UiFontSizeControl
                  :model-value="uiFontSize"
                  @update:model-value="setUiFontSize"
                />
                <SpeedSettingControl
                  v-if="fastModeAvailable"
                  :model-value="fastModeEnabled"
                  :is-saving="isUpdatingFastMode"
                  :error="fastModeError"
                  @update:model-value="setFastModeEnabled"
                />
                <QuestionSettingControl />
              </div>
            </div>
          </section>

          <UnifiedProviderStatus
            class="sidebar-rate-limits"
            :rate-limits="accountRateLimits"
            :refresh-rate-limits="refreshAccountRateLimits"
            :use-rate-limit-reset="useRateLimitReset"
            :is-using-rate-limit-reset="isUsingRateLimitReset"
            @providers-changed="onProvidersChanged"
          />
        </div>
      </section>
    </template>

    <template #content>
      <section
        class="content-root"
        :class="{
          'has-workspace-review': workspaceReviewOpen,
          'has-board-detail': isBoardsRoute && Boolean(activeProjectBoardFeature),
          'has-floating-header': phoneHeaderOverlay,
        }"
      >
        <ContentHeader
          :title="contentTitle"
          :overlay="phoneHeaderOverlay"
          :hide-title="isHomeRoute"
          :title-clickable="isChatRoute"
          title-hint="Chat details"
          @title-click="openChatDetails(selectedThreadId)"
        >
          <template #leading>
            <template v-if="isMobile">
              <HeaderRoundButton v-if="phoneHeaderBackThreadId" class="phone-header-back" aria-label="Back to the parent chat" title="Back to the parent chat" @click="onSelectThread(phoneHeaderBackThreadId)">
                <ArrowLeft :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
              <HeaderRoundButton v-else class="phone-header-menu" aria-label="Open sidebar" title="Open sidebar" @click="setSidebarCollapsed(false)">
                <Menu :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
            </template>
            <SidebarThreadControls
              v-else-if="isSidebarCollapsed"
              class="sidebar-thread-controls-header-host"
              :is-sidebar-collapsed="isSidebarCollapsed"
              :show-new-thread-button="true"
              @toggle-sidebar="setSidebarCollapsed(!isSidebarCollapsed)"
              @start-new-thread="onStartNewThreadFromToolbar"
            />
          </template>
          <template v-if="Boolean(contentProjectLabel || chatStatus)" #meta>
            <ChatHeaderSubtitle :folder="contentProjectLabel" :status="chatStatus" :title="contentProjectPath || undefined" />
          </template>
          <template #actions>
            <div class="content-header-tools" :class="{ 'is-phone': isMobile }">
            <template v-if="isChatRoute">
              <!-- Phones fold the board and summary into one sheet, to leave the title room. -->
              <template v-if="isMobile">
                <HeaderRoundButton class="phone-header-more" title="More for this chat" aria-label="More for this chat" @click="chatBoardMenuOpen = true">
                  <Ellipsis :stroke-width="1.75" aria-hidden="true" />
                </HeaderRoundButton>
                <BottomSheet v-model:open="chatBoardMenuOpen" title="This chat">
                  <p class="phone-sheet-label">Project board</p>
                  <div class="phone-sheet-rows">
                    <button v-for="action in chatBoardActions" :key="action.key" type="button" class="phone-sheet-row" @click="action.run">
                      <span>{{ action.label }}</span>
                      <ChevronRight class="phone-sheet-row-chevron" aria-hidden="true" />
                    </button>
                  </div>
                  <template v-if="showWorkspaceSummary">
                    <p class="phone-sheet-label">Workspace</p>
                    <div class="phone-sheet-rows">
                      <button type="button" class="phone-sheet-row" @click="openPhoneWorkspaceSummary">
                        <span class="phone-sheet-row-copy">
                          <span>Summary</span>
                          <span class="phone-sheet-row-note">Branch and uncommitted changes</span>
                        </span>
                        <ChevronRight class="phone-sheet-row-chevron" aria-hidden="true" />
                      </button>
                    </div>
                  </template>
                </BottomSheet>
              </template>
              <Popover v-else v-model:open="chatBoardMenuOpen">
                <PopoverTrigger as-child>
                  <button type="button" class="header-icon-button" title="Project board" aria-label="Project board actions"><SquareKanban aria-hidden="true" /></button>
                </PopoverTrigger>
                <PopoverContent class="chat-board-menu" align="end" :side-offset="8" aria-label="Project board actions" @close-auto-focus="trackFeatureOpen && $event.preventDefault()">
                  <p>Project board</p>
                  <button v-for="action in chatBoardActions" :key="action.key" type="button" class="chat-board-menu-item" @click="action.run">{{ action.label }}</button>
                </PopoverContent>
              </Popover>
            </template>
            <WorkspaceSummaryButton
              v-if="showWorkspaceSummary"
              ref="workspaceSummaryRef"
              :as-sheet="isMobile"
              :thread-id="selectedThreadId"
              :cwd="selectedThread?.cwd ?? ''"
              :thread-in-progress="isSelectedThreadInProgress"
              :last-turn-changes="latestTurnReviewChanges"
              @review-open-change="workspaceReviewOpen = $event"
            />
            <ChatDoneButton v-if="isChatRoute && selectedThread && !selectedThread.inProgress" :thread-id="selectedThreadId" :done="isSelectedChatDone" />
            </div>
            <NotificationSettingsButton
              ref="notificationSettingsRef"
              :threads="notificationThreads"
              :active-thread-id="selectedThreadId"
              :board-attention="projectBoardAttention"
              :board-thread-ids="boardManagedThreadIds"
              :board-activity-titles="boardActivityTitles"
              :board-activity="boardActivity"
              :thread-sources="threadSourceById"
              :helpers-loading="helperActivity.loading.value"
              :helpers-error="helperActivity.error.value"
              :pending-requests="pendingServerRequests"
              :pinned-thread-ids="pinnedThreadIds"
              :read-at-by-thread-id="readStateByThreadId"
              :delete-thread="deleteThreadById"
              :new-chat-folders="newThreadFolderOptions"
              :new-chat-cwd="newThreadCwd"
              :home-directory="homeDirectory"
              :start-chat="startChatFromInbox"
              @respond-server-request="onRespondServerRequest"
              @refresh-helpers="refreshHelperActivity"
              @set-thread-pinned="updatePinnedThread"
              @select-thread="onSelectThread"
              @select-board-question="openProjectBoardQuestion"
              @open-voice-result="onNavigateVoiceResult"
              @open-accounts="showAccounts"
            />
          </template>
        </ContentHeader>

        <section class="content-body">
          <template v-if="isBoardsRoute">
            <BoardWorkOverview
              v-if="isBoardOverview"
              :snapshot="projectBoardSnapshot" :activity="boardActivity" :pending-requests="pendingServerRequests"
              :projects="projectBoardProjectOptions" :is-loading="isLoadingProjectBoards" :error="projectBoardError"
              @select-board="openProjectBoard" @select-feature="setProjectBoardFeature" @select-thread="onSelectThread"
              @select-project="openProjectBoardProject" @plan-project="openBoardPlanner('', $event)"
            />
            <ProjectBoardsHub
              v-else
              :snapshot="projectBoardSnapshot"
              :pending-requests="pendingServerRequests"
              :is-loading="isLoadingProjectBoards"
              :is-mutating="isMutatingProjectBoards"
              :error="projectBoardError"
              :projects="projectBoardProjectOptions"
              :initial-board-id="routeBoardId"
              :initial-feature-id="routeFeatureId"
              :initial-question-id="routeQuestionId"
              :initial-project-path="routeBoardProjectPath"
              @select-project="openProjectBoardProject"
              @select-board="openProjectBoard"
              @select-feature="setProjectBoardFeature"
              :actions="{
                ensureBoard: onEnsureProjectBoard, createBoard: onCreateProjectBoard,
                updateBoard: updateProjectBoard, deleteBoard: deleteProjectBoard, createAgent: createProjectBoardAgent, updateAgent: updateProjectBoardAgent,
                createCard: onCreateProjectBoardCard, updateCard: updateProjectBoardCard,
                deleteCard: deleteProjectBoardCard, addComment: onAddProjectBoardComment,
                answerQuestion: onAnswerProjectBoardQuestion, startFeature: onStartProjectBoardFeature,
                stopFeature: stopProjectBoardFeature,
                startQueue: startProjectBoardQueue, stopQueue: stopProjectBoardQueue,
                clearError: clearProjectBoardError,
              }"
              @plan-board="openBoardPlanner"
              @show-overview="openBoardsHub"
              @select-thread="onSelectThread"
            />
          </template>
          <template v-else-if="isScheduledRoute">
            <ScheduledTasksHub
              :tasks="automationSnapshot.tasks"
              :runs="automationSnapshot.runs"
              :is-loading="isLoadingAutomations"
              :error="automationError"
              :threads="notificationThreads"
              :default-cwd="newThreadCwd"
              :models="availableModelIds"
              :model-labels="modelLabelsById"
              :current-thread-id="selectedThreadId"
              @create="onCreateAutomation"
              @update="onUpdateAutomation"
              @delete="onDeleteAutomation"
              @run="onRunAutomation"
              @select-thread="onSelectThread"
              @update-run="onUpdateAutomationRun"
            />
          </template>
          <template v-else-if="isSkillsRoute">
            <SkillsHub @skills-changed="onSkillsChanged" />
          </template>
          <template v-else-if="isMcpRoute">
            <McpHub />
          </template>
          <template v-else-if="isPluginsRoute">
            <PluginsHub :cwd="composerCwd" @plugins-changed="onPluginsChanged" />
          </template>
          <template v-else-if="isVoiceRoute">
            <div class="content-grid voice-route">
              <VoicePicker
                :code="routeVoiceCode"
                @select="onSelectVoiceChat"
                @new-chat="(code) => router.replace({ name: 'home', query: { voice: code } })"
                @open-activity="(link) => router.replace({ name: 'home', query: voiceActivityQuery(link.focus, link.code) })"
                @navigate="onNavigateVoiceResult"
                @open-home="router.push({ name: 'home' })"
              />
            </div>
          </template>
          <template v-else-if="isHomeRoute">
            <div class="content-grid">
              <div class="new-thread-empty">
                <h2 class="new-thread-heading">What should we work on?</h2>
                <NewThreadFolderPicker ref="newThreadFolderPickerRef" :model-value="newThreadCwd"
                  :options="newThreadFolderOptions" placeholder="Choose folder"
                  :default-add-value="defaultNewProjectName" :home-directory="homeDirectory"
                  :disabled="projectRegistrationBusy" @update:model-value="onSelectNewThreadFolder"
                  @add="onAddNewProject" />
                <p v-if="projectRegistrationBusy" class="new-thread-project-status" role="status">Opening project…</p>
                <div v-else-if="projectRegistrationError" class="new-thread-project-error" role="alert">
                  <p>{{ projectRegistrationError }}</p>
                  <p v-if="projectRegistrationRequest" class="new-thread-project-path">{{ projectRegistrationRequest.path }}</p>
                  <Button v-if="projectRegistrationRequest" variant="outline" type="button" @click="onAddNewProject('', true)">Retry opening project</Button>
                </div>
              </div>

              <VoiceDeliveryBanner
                v-if="visibleVoiceDelivery"
                :key="visibleVoiceDelivery.result.code"
                v-model:result="visibleVoiceDelivery.result"
                open-chat
                @stopped="onVoiceDeliveryStopped"
                @open="openVoiceChat"
                @dismiss="voiceDelivery = null"
              />
              <VoiceDraftBanner
                v-if="visibleVoiceBanner"
                :heard="visibleVoiceBanner.heard"
                :note="visibleVoiceBanner.note"
                :project-choices="visibleVoiceBanner.projectChoices"
                :one-tap="visibleVoiceBanner.oneTap"
                :busy="voiceStartBusy"
                @dismiss="voiceBanner = null"
                @choose-project="onChooseVoiceProject"
                @start-project="onStartVoiceProject"
                @edit-first="onVoiceEditFirst"
                @other-project="openNewThreadFolderPicker"
              />
              <UsageLimitBanner :provider="composerProvider" :codex-rate-limits="accountRateLimits" @see-usage="showUsage" />
              <ThreadComposer ref="threadComposerRef" :active-thread-id="composerThreadContextId"
                :phone="isMobile"
                :cwd="composerCwd"
                :models="availableModelIds" :model-options="availableModels" :provider="composerProvider" :selected-model="selectedModelId"
                :selected-reasoning-effort="selectedReasoningEffort" :skills="installedSkills"
                :threads="composerThreadMentions"
                :thread-token-usage="null"
                :show-context-usage="false"
                :goal="null"
                :send-disabled="projectRegistrationBusy"
                :turn-activity-label="composerTurnActivityLabel"
                :is-turn-in-progress="false"
                :is-interrupting-turn="false" @submit="onSubmitThreadMessage"
                @set-goal="onSetGoal" @clear-goal="onClearGoal" @update-goal-status="onUpdateGoalStatus"
                @update:selected-model="onSelectModel" @update:selected-reasoning-effort="onSelectReasoningEffort" />
            </div>
          </template>
          <template v-else>
            <div class="content-grid">
              <section v-if="selectedHelperParentId" class="board-chat-context helper-chat-context" aria-label="Helper chat">
                <div class="board-chat-links">
                  <span>{{ selectedHelperBoard ? 'Managed by the Lead' : 'Managed by the parent chat' }}<template v-if="selectedHelperBoard"> · {{ selectedHelperBoard.title }}</template></span>
                  <button type="button" @click="onSelectThread(selectedHelperParentId)">{{ selectedHelperBoard ? 'Open Lead' : 'Open parent chat' }}</button>
                </div>
                <p>Use {{ selectedHelperBoard ? 'the Lead' : 'the parent chat' }} to redirect or stop this work.</p>
              </section>
              <section v-if="selectedChatBoard" class="board-chat-context" aria-label="Tracked work">
                <div class="board-chat-links">
                  <SquareKanban aria-hidden="true" />
                  <button type="button" class="board-chat-feature" @click="openLinkedFeature">{{ selectedChatFeature?.title || selectedChatBoard.name + ' · Planning' }}</button>
                  <span class="board-chat-status">{{ selectedChatStatus }}</span>
                  <button type="button" @click="openProjectBoard(selectedChatBoard.id)">View board</button>
                </div>
                <BoardRunSettings :run="selectedChatRun" />
                <p v-if="projectBoardError" role="alert">{{ projectBoardError }} <button type="button" @click="clearProjectBoardError">Dismiss</button></p>
                <p v-if="selectedChatQuestion"><button type="button" @click="openProjectBoardQuestion({ boardId: selectedChatBoard.id, featureId: selectedChatFeature!.id, questionId: selectedChatQuestion.id })">Answer needed: {{ selectedChatQuestion.prompt }}</button></p>
                <p v-else-if="selectedChatNativeQuestion">The Lead is waiting for your decision below.</p>
                <p v-else-if="selectedChatRun?.error">{{ selectedChatRun.error }}</p>
                <p v-else-if="selectedChatStatus === 'Needs review'">Review the result below. Open the feature for its plan and checks.</p>
                <p v-if="selectedChatFeature?.status === 'done'" class="board-chat-mode-help">Ask questions or request changes here. Questions keep the card done; the Lead reopens it when starting changes.</p>
                <div v-if="selectedChatFeature && !selectedChatIsRunning && canPlanChatFeature" class="board-chat-mode">
                  <label><span>Next message</span><select v-model="boardReplyMode" aria-label="Lead reply mode"><option value="plan">Plan only</option><option value="execute">Continue work</option></select></label>
                  <span>{{ boardReplyMode === 'plan' ? 'Read-only. Switch back here at any time.' : 'Work starts when you send.' }}</span>
                </div>
                <p v-else-if="selectedChatFeature && selectedChatIsRunning && selectedChatRun?.kind === 'plan'" class="board-chat-mode-help">Planning is read-only. Finish or stop this run to switch to work.</p>
                <p v-else-if="!selectedChatFeature" class="board-chat-mode-help">Ask about results or plan what comes next here. Discussion keeps finished cards Done; new work is saved as draft cards for review.</p>
                <details v-if="selectedChatFeature && !selectedChatIsRunning" ref="boardChatOptionsRef" class="board-chat-options"><summary>{{ selectedChatFeature.status === 'review' ? 'Request changes' : 'Reply settings' }}<span v-if="boardChatSendDisabled && !selectedChatQuestion && !selectedChatNativeQuestion"> · choose access</span></summary><div class="board-chat-reply-controls">
                  <span v-if="boardReplyMode === 'execute' && chatExecutionAccess === 'full-access'">Full access · no approval prompts</span>
                  <label v-if="boardReplyMode === 'execute' && chatLeadNeedsWrite"><input v-model="boardReplyWrite" type="checkbox" />Allow workspace changes</label>
                  <button type="button" @click="openLinkedFeature">Lead settings</button>
                </div></details>
                <div v-if="!selectedChatFeature || selectedChatFeature.sourceThreadId || selectedChatBoard.sourceThreadId" class="board-chat-source">
                  <button v-if="!selectedChatFeature" type="button" @click="openProjectBoard(selectedChatBoard.id)">Review cards</button>
                  <button v-if="selectedChatFeature?.sourceThreadId || selectedChatBoard.sourceThreadId" type="button" @click="onSelectThread(selectedChatFeature?.sourceThreadId || selectedChatBoard.sourceThreadId)">{{ selectedChatFeature ? 'Original chat' : 'Back to original chat' }}</button>
                  <button v-else-if="!selectedChatFeature" type="button" @click="onStartNewThreadFromToolbar">New chat</button>
                </div>
              </section>
              <section v-if="sourceChatBoard" class="board-chat-context source-board-context" aria-label="Linked board">
                <div class="source-board-heading">
                  <SquareKanban aria-hidden="true" />
                  <label v-if="sourceChatBoards.length > 1"><span class="sr-only">Linked board</span><select v-model="sourceChatBoardId" aria-label="Linked board"><option v-for="board in sourceChatBoards" :key="board.id" :value="board.id">{{ board.name }}</option></select></label>
                  <strong v-else>{{ sourceChatBoard.name }}</strong>
                  <button type="button" @click="openProjectBoard(sourceChatBoard.id)">Review board</button>
                </div>
                <p>{{ sourceChatBoardProgress }} · Plan, results, and checks</p>
              </section>
              <div class="content-thread">
                <ThreadConversation :messages="filteredMessages" :is-loading="isLoadingMessages"
                  :active-thread-id="composerThreadContextId" :scroll-state="selectedThreadScrollState"
                  :has-earlier-messages="selectedThreadHasEarlierMessages"
                  :is-loading-earlier-messages="isLoadingSelectedThreadEarlierMessages"
                  :earlier-load-error="selectedThreadEarlierLoadError"
                  :live-overlay="liveOverlay"
                  :pending-requests="selectedThreadServerRequests"
                  :is-turn-in-progress="isSelectedThreadInProgress"
                  :submit-question-answer="onSubmitQuestionAnswer"
                  :is-forking-thread="isForkingThread"
                  :is-rolling-back="isRollingBack"
                  :thread-cwd="selectedThread?.cwd ?? ''"
                  :model-options="availableModels"
                  :thread-has-worktree="selectedThread?.hasWorktree === true"
                  :automation-proposals="selectedAutomationProposals"
                  :automation-tasks="automationSnapshot.tasks"
                  @update-scroll-state="onUpdateThreadScrollState"
                  @load-earlier="loadEarlierMessages()"
                  @respond-server-request="onRespondServerRequest"
                  @resolve-automation-proposal="onResolveAutomationProposal"
                  @add-response-annotation="onAddResponseAnnotation"
                  @fork="onForkThread"
                  @rollback="onRollback" />
              </div>

              <div class="composer-with-queue" @focusin="collapseBoardReplyOptions">
                <LimitContinuation
                  v-if="!isHomeRoute && selectedThreadNeedsLimitContinuation"
                  @continue="continueSelectedThreadAfterLimit"
                />
                <BackgroundTasks
                  :tasks="composerBackgroundTasks"
                  @stop="stopThreadBackgroundTask"
                />
                <QueuedMessages
                  :messages="selectedThreadQueuedMessages"
                  @steer="steerQueuedMessage"
                  @delete="removeQueuedMessage"
                />
                <VoiceDeliveryBanner
                  v-if="visibleVoiceDelivery"
                  :key="visibleVoiceDelivery.result.code"
                  v-model:result="visibleVoiceDelivery.result"
                  @stopped="onVoiceDeliveryStopped"
                  @dismiss="voiceDelivery = null"
                />
                <VoiceDraftBanner
                  v-if="visibleVoiceBanner"
                  :heard="visibleVoiceBanner.heard"
                  :note="visibleVoiceBanner.note"
                  @dismiss="voiceBanner = null"
                />
                <UsageLimitBanner :provider="composerProvider" :codex-rate-limits="accountRateLimits" @see-usage="showUsage" />
                <ThreadComposer ref="threadComposerRef" :active-thread-id="composerThreadContextId"
                  :phone="isMobile"
                  :submit-message="selectedChatBoard ? onSubmitBoardChatMessage : undefined"
                  :send-disabled="Boolean(selectedChatBoard) && boardChatSendDisabled"
                  :hide-model-settings="Boolean(selectedChatBoard)"
                  :cwd="composerCwd"
                  :models="composerModelIds"
                  :model-options="availableModels"
                  :provider="composerProvider"
                  :selected-model="selectedModelId" :selected-reasoning-effort="selectedReasoningEffort"
                  :skills="installedSkills"
                  :threads="composerThreadMentions"
                  :thread-token-usage="composerThreadTokenUsage"
                  :show-context-usage="true"
                  :goal="selectedThreadGoal"
                  :turn-activity-label="composerTurnActivityLabel"
                  :is-turn-in-progress="isSelectedThreadInProgress" :is-interrupting-turn="isInterruptingTurn || Boolean(selectedChatFeature && isMutatingProjectBoards)"
                  new-chat-available
                  @new-chat="onStartNewThreadFromToolbar"
                  @submit="onSubmitThreadMessage" @update:selected-model="onSelectModel"
                  @update:selected-reasoning-effort="onSelectReasoningEffort" @interrupt="onInterruptTurn"
                  @set-goal="onSetGoal" @clear-goal="onClearGoal" @update-goal-status="onUpdateGoalStatus" />
              </div>
            </div>
          </template>
        </section>
      </section>
    </template>
  </DesktopLayout>
  <ChatSearchDialog
    :open="isChatSearchOpen"
    :threads="notificationThreads"
    :pinned-thread-ids="pinnedThreadIds"
    :project-display-name-by-id="projectDisplayNameById"
    @close="closeChatSearch"
    @select="onSelectSearchThread"
  />
  <TrackFeatureDialog v-model:open="trackFeatureOpen" :source-thread-id="trackSourceThreadId"
    :initial-brief="trackInitialBrief" :boards="trackBoards" :agents="projectBoardSnapshot.agents"
    :created-feature-id="trackCreatedFeatureId" :on-track="onTrackFeature" @plan-project="openTrackProjectPlan" />
  <BoardPlanDialog
    v-model:open="boardPlanDialogOpen"
    :board-id="boardPlanTargetId" :source-thread-id="boardPlanSourceThreadId"
    :board-name="boardPlanTarget?.name" :inherited-source-thread-id="boardPlanTarget?.sourceThreadId"
    :initial-plan="boardPlanInitialText" :initial-project-path="boardPlanProjectPath"
    :initial-coordinator-id="boardPlanTarget?.coordinatorAgentId"
    :initial-team="boardPlanTarget"
    :projects="projectBoardProjectOptions" :agents="projectBoardSnapshot.agents"
    :on-plan="onPlanProjectBoard"
  />
  <div class="build-badge" aria-label="Worktree name">
    WT {{ worktreeName }}
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, Blocks, CalendarClock, ChevronRight, Ellipsis, Menu, SquareKanban } from '@lucide/vue'
import { useRoute, useRouter } from 'vue-router'
import DesktopLayout from './components/layout/DesktopLayout.vue'
import SidebarThreadTree from './components/sidebar/SidebarThreadTree.vue'
import ContentHeader from './components/content/ContentHeader.vue'
import ChatDoneButton from './components/content/chrome/ChatDoneButton.vue'
import ChatHeaderSubtitle from './components/content/chrome/ChatHeaderSubtitle.vue'
import UsageLimitBanner from './components/content/chrome/UsageLimitBanner.vue'
import HeaderRoundButton from './components/content/chrome/HeaderRoundButton.vue'
import { useThreadDone } from './composables/useThreadDone'
import { useInboxCards } from './composables/useInboxCards'
import { useRelativeTimeClock } from './composables/useRelativeTimeClock'
import { shownInboxCards } from './utils/notificationActivity'
import { refreshProviderHealth } from './composables/useProviderHealth'
import BottomSheet from './components/ui/sheet/BottomSheet.vue'
import { useChatDetailsSheet } from './composables/useChatDetailsSheet'
import { chatHeaderStatus } from './utils/phoneChrome'
import ThreadConversation from './components/content/ThreadConversation.vue'
import ThreadComposer, { type SubmitPayload } from './components/content/ThreadComposer.vue'
import TrackFeatureDialog from './components/content/TrackFeatureDialog.vue'
import { useComposerDraftStore } from './stores/composerDrafts'
import { collectProjectBoardActivity, shouldSurfaceUnlistedBoardActivity } from './utils/projectBoardActivity'
import { collectThreadHelpers } from './utils/threadHelpers'
import { useThreadHelperActivity } from './composables/useThreadHelperActivity'
import QueuedMessages from './components/content/QueuedMessages.vue'
import BackgroundTasks from './components/content/BackgroundTasks.vue'
import LimitContinuation from './components/content/LimitContinuation.vue'
import NewThreadFolderPicker from './components/content/NewThreadFolderPicker.vue'
import VoicePicker from './components/content/VoicePicker.vue'
import VoiceDraftBanner from './components/content/VoiceDraftBanner.vue'
import VoiceDeliveryBanner from './components/content/VoiceDeliveryBanner.vue'
import { getVoiceResult, getVoiceSettings, sendVoiceResult } from './api/voice'
import { isVoiceCode, type VoiceAgent, type VoiceProjectOption, type VoiceStoredResult } from './types/voice'
import { isDeliveryActive } from './utils/voiceDelivery'
import { modelForVoiceAgent, NEW_THREAD_DRAFT_KEY, planVoicePrefill, queryWithoutVoice, voiceCodeFromQuery, voiceQueryOnly } from './utils/voicePrefill'
import { activityLinkFromQuery, EXPIRED_VOICE_NOTE, queryWithoutActivityLink, voiceActivityNote, voiceActivityQuery, type ActivityLanding, type ActivityLink, type VoiceActivityNote } from './utils/voiceLanding'
import { createBoardTeamDraft } from './utils/boardTeamDraft'
import BoardPlanDialog, { type BoardPlanDraft } from './components/content/BoardPlanDialog.vue'
import BoardRunSettings from './components/content/BoardRunSettings.vue'
import Button from './components/ui/button/Button.vue'
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover'
import ChatSearchDialog from './components/content/ChatSearchDialog.vue'
import UnifiedProviderStatus from './components/content/UnifiedProviderStatus.vue'
import { providerForModelId, providerForThreadId, type ChatProvider } from './utils/chatProvider'
import AppearanceSetting from './components/content/AppearanceSetting.vue'
import UiFontSizeControl from './components/content/UiFontSizeControl.vue'
import SpeedSettingControl from './components/content/SpeedSettingControl.vue'
import NotificationSettingsButton from './components/content/NotificationSettingsButton.vue'
import QuestionSettingControl from './components/content/QuestionSettingControl.vue'
import WorkspaceSummaryButton from './components/content/WorkspaceSummaryButton.vue'
import SidebarThreadControls from './components/sidebar/SidebarThreadControls.vue'
import IconTablerChevronDown from './components/icons/IconTablerChevronDown.vue'
import IconTablerFilePencil from './components/icons/IconTablerFilePencil.vue'
import IconTablerPlug from './components/icons/IconTablerPlug.vue'
import IconTablerPuzzle from './components/icons/IconTablerPuzzle.vue'
import IconTablerSearch from './components/icons/IconTablerSearch.vue'
import { useDesktopState } from './composables/useDesktopState'
import { useMobile } from './composables/useMobile'
import { usePinnedThreads } from './composables/usePinnedThreads'
import { useAutomations } from './composables/useAutomations'
import { useProjectBoards } from './composables/useProjectBoards'
import { useTheme } from './composables/useTheme'
import { useUiFontSize } from './composables/useUiFontSize'
import {
  getHomeDirectory,
  getProjectRootSuggestion,
  openProjectRoot,
  getThreadSummary,
  type PluginMentionParam,
  type ThreadMentionParam,
} from './api/codexGateway'
import type { ReasoningEffort, ResponseTextAnnotation, ThreadScrollState, UiMessage, UiThread, UiProjectGroup } from './types/codex'
import type { AutomationDraft } from './types/automations'
import type { ProjectBoardCardCreateInput, ProjectBoardCreateInput, ProjectBoardExecutionAccess, ProjectBoardStatus } from './types/projectBoards'

import { h, type AsyncComponentLoader } from 'vue'
import ScreenLoadState from './components/content/ScreenLoadState.vue'

function lazyScreen(loader: AsyncComponentLoader) {
  return defineAsyncComponent({ loader, loadingComponent: ScreenLoadState,
    errorComponent: () => h(ScreenLoadState, { failed: true }), delay: 200, timeout: 20_000 })
}
const SkillsHub = lazyScreen(() => import('./components/content/SkillsHub.vue'))
const McpHub = lazyScreen(() => import('./components/content/McpHub.vue'))
const PluginsHub = lazyScreen(() => import('./components/content/PluginsHub.vue'))
const ScheduledTasksHub = lazyScreen(() => import('./components/content/ScheduledTasksHub.vue'))
const ProjectBoardsHub = lazyScreen(() => import('./components/content/ProjectBoardsHub.vue'))
const BoardWorkOverview = lazyScreen(() => import('./components/content/BoardWorkOverview.vue'))

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'codex-web-local.sidebar-collapsed.v1'
const SIDEBAR_TOOLS_OPEN_STORAGE_KEY = 'codex-web-local.sidebar-tools-open.v1'
const NEW_THREAD_CWD_STORAGE_KEY = 'codex-web-local.new-thread-cwd.v1'
const worktreeName = import.meta.env.VITE_WORKTREE_NAME ?? 'unknown'

const {
  projectGroups,
  threadSourceById,
  readStateByThreadId,
  projectDisplayNameById,
  selectedThread,
  selectedThreadGoal,
  selectedThreadTokenUsage,
  selectedThreadScrollState,
  selectedThreadServerRequests,
  pendingServerRequests,
  selectedThreadActiveTurnId,
  prepareThreadMessageInput,
  selectedLiveOverlay,
  selectedThreadId,
  availableModelIds,
  availableModels,
  selectedModelId,
  selectedReasoningEffort,
  setBoardManagedThreadIds,
  fastModeAvailable,
  fastModeEnabled,
  isUpdatingFastMode,
  fastModeError,
  accountRateLimits,
  installedSkills,
  messages,
  selectedThreadHasEarlierMessages,
  isLoadingSelectedThreadEarlierMessages,
  selectedThreadEarlierLoadError,
  isLoadingThreads,
  isLoadingMessages,
  isSendingMessage,
  isInterruptingTurn,
  isUsingRateLimitReset,
  refreshAll,
  refreshThreadReadState,
  refreshAccountRateLimits,
  refreshModelPreferences,
  useRateLimitReset,
  refreshSkills,
  loadEarlierMessages,
  selectThread,
  selectThreadFromSearch,
  setThreadScrollState,
  archiveThreadById,
  deleteThreadById,
  renameThread,
  createThreadWithGoal,
  sendMessageToSelectedThread,
  sendQuestionAnswer,
  sendMessageToNewThread,
  setGoalForSelectedThread,
  clearGoalForSelectedThread,
  updateSelectedThreadGoalStatus,
  interruptSelectedThreadTurn,
  continueSelectedThreadInNewChat,
  isForkingThread,
  rollbackSelectedThread,
  isRollingBack,
  selectedThreadQueuedMessages,
  removeQueuedMessage,
  selectedThreadBackgroundTasks,
  stopThreadBackgroundTask,
  selectedThreadNeedsLimitContinuation,
  continueSelectedThreadAfterLimit,
  steerQueuedMessage,
  setSelectedModelId,
  setSelectedReasoningEffort,
  setFastModeEnabled,
  refreshFastModePreference,
  respondToPendingServerRequest,
  renameProject,
  removeProject,
  reorderProject,
  reorderThread,
  pinProjectToTop,
  requestBrowserTurnNotificationsPermission,
  startPolling,
  stopPolling,
} = useDesktopState()

const route = useRoute()
const router = useRouter()
const { isMobile } = useMobile()
const { themePreference, setThemePreference } = useTheme()
const { uiFontSize, setUiFontSize } = useUiFontSize()
const {
  pinnedThreadIds,
  refreshPinnedThreads,
  reorderPinnedThreads,
  updatePinnedThread,
  dispose: disposePinnedThreads,
} = usePinnedThreads()
const {
  snapshot: automationSnapshot,
  isLoading: isLoadingAutomations,
  error: automationError,
  refresh: refreshAutomations,
  start: startAutomations,
  stop: stopAutomations,
  create: createAutomation,
  update: updateAutomation,
  remove: removeAutomation,
  runNow: runAutomationNow,
  resolveProposal: resolveAutomationProposal,
  updateRun: updateAutomationRun,
} = useAutomations()
const {
  snapshot: projectBoardSnapshot,
  isLoading: isLoadingProjectBoards,
  isMutating: isMutatingProjectBoards,
  error: projectBoardError,
  needsInputCount: projectBoardNeedsInputCount,
  load: refreshProjectBoards,
  start: startProjectBoards,
  stop: stopProjectBoards,
  ensureDefaultBoard: ensureProjectBoard,
  createBoard: createProjectBoard,
  updateBoard: updateProjectBoard,
  deleteBoard: deleteProjectBoard,
  createAgent: createProjectBoardAgent,
  updateAgent: updateProjectBoardAgent,
  createCard: createProjectBoardCard,
  updateCard: updateProjectBoardCard,
  deleteCard: deleteProjectBoardCard,
  addComment: addProjectBoardComment,
  answerQuestion: answerProjectBoardQuestion,
  startFeature: startProjectBoardFeature,
  stopFeature: stopProjectBoardFeature,
  sendChatMessage: sendProjectBoardChatMessage,
  planBoard: planProjectBoard,
  startQueue: startProjectBoardQueue,
  stopQueue: stopProjectBoardQueue,
  clearError: clearProjectBoardError,
} = useProjectBoards({ showBrowserNotifications: true })
const composerDraftStore = useComposerDraftStore()
const boardActivity = computed(() => collectProjectBoardActivity(projectBoardSnapshot.value))
const pendingRequestThreadIds = computed(() => new Set(pendingServerRequests.value.map((request) => request.threadId).filter(Boolean)))
const inboxCards = useInboxCards()
const clockNow = useRelativeTimeClock()
/**
 * Chats that finished their reply and wait on a decision Jo has not made yet: the sidebar and the
 * chat's header say they need him. A chat still replying says it is working.
 */
const decisionCardThreadIds = computed(() => {
  const replying = new Set(notificationThreads.value.flatMap((thread) => thread.inProgress ? [thread.id] : []))
  return shownInboxCards(inboxCards.items.value, clockNow.value, inboxCards.answeringIds.value)
    .flatMap((card) => card.kind === 'decision' && !replying.has(card.threadId) ? [card.threadId] : [])
})
const waitingThreadIds = computed(() => [...new Set([...pendingRequestThreadIds.value, ...decisionCardThreadIds.value])])
const boardThreads = computed(() => Object.fromEntries(boardActivity.value.filter((item) => item.threadId).map((item) => [item.threadId, {
  boardId: item.boardId, featureId: item.featureId, title: item.title,
  status: (pendingRequestThreadIds.value.has(item.threadId) ? 'needs_input' : item.runKind === 'follow_up' ? item.featureStatus : item.status === 'running' || item.status === 'paused' ? 'working' : item.status) as ProjectBoardStatus,
}])))
const sidebarProjectGroups = computed<UiProjectGroup[]>(() => {
  // A chat blocked on the user's answer is not working, board chat or not.
  const groups = projectGroups.value.map((group) => ({ ...group, threads: group.threads.map((thread) => pendingRequestThreadIds.value.has(thread.id) ? { ...thread, inProgress: false } : thread) }))
  const known = new Set(groups.flatMap((group) => group.threads.map((thread) => thread.id)))
  for (const activity of boardActivity.value) {
    if (!activity.threadId || known.has(activity.threadId)) continue
    if (!shouldSurfaceUnlistedBoardActivity(activity)) continue
    const board = projectBoardSnapshot.value.boards.find((entry) => entry.id === activity.boardId)
    if (!board) continue
    let group = groups.find((entry) => entry.threads.some((thread) => thread.cwd === board.projectPath) || entry.projectName === board.projectName)
    if (!group) { group = { projectName: board.projectName, threads: [] }; groups.push(group) }
    group.threads.unshift({ id: activity.threadId, title: activity.title, projectName: group.projectName, cwd: board.projectPath,
      createdAtIso: activity.updatedAtIso, updatedAtIso: activity.updatedAtIso, preview: activity.summary,
      inProgress: activity.status === 'running' && !pendingRequestThreadIds.value.has(activity.threadId), unread: false, hasWorktree: false })
    known.add(activity.threadId)
  }
  return groups
})
const selectedChatFeature = computed(() => projectBoardSnapshot.value.cards.find((card) => card.type === 'feature' && card.threadId && card.threadId === selectedThreadId.value))
const selectedChatBoard = computed(() => projectBoardSnapshot.value.boards.find((board) => selectedChatFeature.value
  ? board.id === selectedChatFeature.value.boardId : Boolean(board.planningThreadId) && board.planningThreadId === selectedThreadId.value))
const sourceChatBoards = computed(() => selectedThreadId.value
  ? projectBoardSnapshot.value.boards.filter((board) => board.sourceThreadId === selectedThreadId.value && board.id !== selectedChatBoard.value?.id) : [])
const sourceChatBoardId = ref('')
watch([() => selectedThreadId.value, sourceChatBoards], ([threadId, boards], previous) => {
  if (threadId !== previous?.[0] || !boards.some((board) => board.id === sourceChatBoardId.value)) sourceChatBoardId.value = boards.find((board) => board.id === route.query.board)?.id || boards[0]?.id || ''
}, { immediate: true })
watch(() => route.query.board, (boardId) => {
  if (sourceChatBoards.value.some((board) => board.id === boardId)) sourceChatBoardId.value = boardId as string
})
const sourceChatBoard = computed(() => sourceChatBoards.value.find((board) => board.id === sourceChatBoardId.value))
const sourceChatBoardProgress = computed(() => {
  const snapshot = projectBoardSnapshot.value
  const features = snapshot.cards.filter((card) => card.boardId === sourceChatBoard.value?.id && card.type === 'feature')
  const questionFeatures = new Set(snapshot.questions.filter((question) => question.status === 'open').map((question) => {
    const card = snapshot.cards.find((entry) => entry.id === question.cardId)
    return card?.parentCardId || card?.id
  }))
  const statuses = features.map((card) => pendingRequestThreadIds.value.has(card.threadId) || questionFeatures.has(card.id)
    ? 'needs_input' : boardActivity.value.find((item) => item.featureId === card.id)?.status || card.status)
  const needsYou = statuses.filter((status) => ['blocked', 'needs_input', 'review'].includes(status)).length
  const done = features.filter((card, index) => boardActivity.value.find((item) => item.featureId === card.id)?.runKind === 'follow_up' ? card.status === 'done' : statuses[index] === 'done').length
  return `${done}/${features.length} done${needsYou ? ` · ${needsYou} need you` : ''}`
})
const selectedChatRun = computed(() => {
  const runs = projectBoardSnapshot.value.runs.filter((run) => run.threadId === selectedThreadId.value && selectedThreadId.value)
    .sort((a, b) => b.startedAtIso.localeCompare(a.startedAtIso))
  return runs.find((run) => ['running', 'queued'].includes(run.status)) || runs[0]
})
const selectedChatIsRunning = computed(() => Boolean(selectedChatRun.value && ['running', 'queued'].includes(selectedChatRun.value.status)))
const selectedChatQuestion = computed(() => projectBoardSnapshot.value.questions.find((question) => question.status === 'open' && Boolean(selectedChatFeature.value) && (question.cardId === selectedChatFeature.value?.id || projectBoardSnapshot.value.cards.some((card) => card.id === question.cardId && card.parentCardId === selectedChatFeature.value?.id))))
const selectedChatNativeQuestion = computed(() => selectedThreadServerRequests.value.length > 0)
const selectedChatStatus = computed(() => {
  if (selectedChatNativeQuestion.value) return selectedThreadServerRequests.value.some((request) => request.method.includes('requestApproval')) ? 'Approval needed' : 'Answer needed'
  if (selectedChatQuestion.value) return 'Answer needed'
  if (selectedChatIsRunning.value) return selectedChatRun.value?.kind === 'follow_up' || selectedChatRun.value?.planningFollowUp ? 'Conversation' : 'Working'
  if (selectedChatFeature.value?.status === 'review') return 'Needs review'
  if (selectedChatFeature.value?.status === 'done') return 'Done'
  if (selectedChatFeature.value?.status === 'blocked') return 'Blocked'
  if (selectedChatRun.value?.planningFollowUp && selectedChatRun.value.status === 'succeeded' && !selectedChatRun.value.createdCardIds.length) return 'Answered'
  if ((selectedChatFeature.value?.status === 'backlog' && selectedChatFeature.value.planStatus === 'ready' && canPlanChatFeature.value)
    || (selectedChatRun.value?.kind === 'board_plan' && selectedChatRun.value.status === 'succeeded')) return 'Plan ready'
  return 'Paused'
})
const canPlanChatFeature = computed(() => !projectBoardSnapshot.value.cards.some((card) => card.parentCardId === selectedChatFeature.value?.id && card.status !== 'backlog'))
const chatExecutionAccess = computed(() => selectedChatBoard.value?.executionAccess ?? 'full-access')
const chatLeadNeedsWrite = computed(() => {
  const board = selectedChatBoard.value
  return Boolean(board && chatExecutionAccess.value === 'project' && projectBoardSnapshot.value.agents.some((agent) => board.agentIds.includes(agent.id) && agent.sandbox === 'workspace-write'))
})
const boardChatOptionsRef = ref<HTMLDetailsElement | null>(null)
function collapseBoardReplyOptions(event: FocusEvent): void {
  if (isMobile.value && event.target instanceof HTMLTextAreaElement && boardChatOptionsRef.value) boardChatOptionsRef.value.open = false
}
const boardReplyMode = ref<'plan' | 'execute'>('execute')
const boardReplyWrite = ref(false)
watch([() => selectedThreadId.value, () => selectedChatRun.value?.id, () => selectedChatIsRunning.value], () => {
  boardReplyWrite.value = false
  boardReplyMode.value = canPlanChatFeature.value && selectedChatRun.value?.kind === 'plan' && selectedChatFeature.value?.planStatus !== 'ready' ? 'plan' : 'execute'
})
const boardChatSendDisabled = computed(() => Boolean(selectedChatQuestion.value || selectedChatNativeQuestion.value)
  || (selectedChatIsRunning.value ? !selectedThreadActiveTurnId.value : Boolean(selectedChatFeature.value && (
    selectedChatFeature.value.status !== 'done' && boardReplyMode.value === 'execute' && chatLeadNeedsWrite.value && !boardReplyWrite.value))))
const trackFeatureOpen = ref(false)
const chatBoardMenuOpen = ref(false)
/** The chat header's project board menu: a popover on desktop, a sheet on phones. */
const chatBoardActions = computed(() => {
  const closeThen = (run: () => void) => () => { chatBoardMenuOpen.value = false; run() }
  const actions: Array<{ key: string; label: string; run: () => void }> = sourceChatBoards.value.map((board) => ({
    key: `review:${board.id}`, label: `Review ${board.name}`, run: closeThen(() => openProjectBoard(board.id)),
  }))
  if (selectedChatBoard.value || !sourceChatBoards.value.length) actions.push({ key: 'open', label: 'Open project board', run: openChatProjectBoard })
  if (selectedChatFeature.value) actions.push({ key: 'feature', label: 'Open feature', run: closeThen(openLinkedFeature) })
  else if (!selectedChatBoard.value) actions.push({ key: 'track', label: 'Track on board', run: openTrackFeature })
  const originalThreadId = selectedChatBoard.value ? selectedChatFeature.value?.sourceThreadId || selectedChatBoard.value.sourceThreadId : ''
  if (originalThreadId) actions.push({ key: 'original', label: 'Original chat', run: closeThen(() => onSelectThread(originalThreadId)) })
  return actions
})
const trackSourceThreadId = ref('')
const trackProjectPath = ref('')
const trackInitialBrief = ref('')
const trackCreatedFeatureId = ref('')
const trackBoards = computed(() => projectBoardSnapshot.value.boards.filter((board) => board.projectPath === trackProjectPath.value))
const pendingLeadNavigation = ref<{ featureId: string; route: string } | null>(null)
watch(() => projectBoardSnapshot.value, (snapshot) => {
  const pending = pendingLeadNavigation.value
  if (!pending) return
  if (route.fullPath !== pending.route) { pendingLeadNavigation.value = null; return }
  const feature = snapshot.cards.find((card) => card.id === pending.featureId)
  if (feature?.threadId) { pendingLeadNavigation.value = null; onSelectThread(feature.threadId) }
  else if (feature && !snapshot.runs.some((run) => run.cardId === feature.id && ['running', 'queued'].includes(run.status))) pendingLeadNavigation.value = null
})
const boardPlanDialogOpen = ref(false)
const boardPlanTargetId = ref('')
const boardPlanSourceThreadId = ref('')
const boardPlanInitialText = ref('')
const boardPlanProjectPath = ref('')
const boardPlanTarget = computed(() => projectBoardSnapshot.value.boards.find((board) => board.id === boardPlanTargetId.value))
const boardManagedThreadIds = computed(() => Array.from(new Set([
  ...projectBoardSnapshot.value.cards.map((card) => card.threadId),
  ...projectBoardSnapshot.value.boards.map((board) => board.planningThreadId),
  ...projectBoardSnapshot.value.runs.map((run) => run.threadId),
].filter(Boolean))))
const boardActivityTitles = computed(() => Object.fromEntries([
  ...projectBoardSnapshot.value.boards.map((board) => [board.id, board.name]),
  ...projectBoardSnapshot.value.cards.map((card) => [card.id, card.title]),
]))
watch(boardManagedThreadIds, (ids) => setBoardManagedThreadIds(ids), { immediate: true })
const isRouteSyncInProgress = ref(false)
const hasInitialized = ref(false)
const newThreadCwd = ref(loadNewThreadCwd())
const projectRegistrationBusy = ref(false)
const projectRegistrationError = ref('')
const projectRegistrationRequest = ref<{ path: string; createIfMissing: boolean; label: string } | null>(null)
const isSidebarCollapsed = ref(loadSidebarCollapsed())
const isSidebarToolsOpen = ref(loadSidebarToolsOpen())
const isChatSearchOpen = ref(false)
const defaultNewProjectName = ref('New Project (1)')
const homeDirectory = ref('')
const visibleThreadIdsForShortcuts = ref<string[]>([])
const hasVisibleThreadShortcutOrder = ref(false)
const isCommandKeyHeld = ref(false)
const threadComposerRef = ref<{
  toggleDictation: () => void
  addResponseAnnotation: (annotation: ResponseTextAnnotation) => void
  focusComposer: () => void
} | null>(null)
const notificationSettingsRef = ref<{
  openActivityCenter: (landing: ActivityLanding) => void
  toggleActivityCenter: () => boolean
  isActivityCenterOpen: () => boolean
  selectActivityShortcut: (index: number) => boolean
} | null>(null)
let lastAppResumeRefreshAt = 0
const chatSearchShortcutLabel = /Mac|iPhone|iPad|iPod/u.test(navigator.platform) ? '⌘K' : 'Ctrl K'
const boardShortcutLabel = /Mac|iPhone|iPad|iPod/u.test(navigator.platform) ? '⌘B' : 'Ctrl B'

const routeThreadId = computed(() => {
  const rawThreadId = route.params.threadId
  return typeof rawThreadId === 'string' ? rawThreadId : ''
})
const routeBoardId = computed(() => {
  const rawBoardId = route.params.boardId
  return typeof rawBoardId === 'string' ? rawBoardId : ''
})
const routeFeatureId = computed(() => typeof route.query.feature === 'string' ? route.query.feature : '')
const routeQuestionId = computed(() => typeof route.query.question === 'string' ? route.query.question : '')
const routeBoardProjectPath = computed(() => typeof route.query.project === 'string' ? route.query.project : '')

const knownThreadIdSet = computed(() => {
  const ids = new Set<string>(pinnedThreadIds.value)
  for (const group of projectGroups.value) {
    for (const thread of group.threads) {
      ids.add(thread.id)
    }
  }
  return ids
})

const catalogThreads = computed<UiThread[]>(() => {
  const threads: UiThread[] = []
  const seen = new Set<string>()
  for (const group of projectGroups.value) {
    for (const thread of group.threads) {
      if (!thread.id || seen.has(thread.id)) continue
      seen.add(thread.id)
      threads.push(thread)
    }
  }
  return threads.sort((left, right) => {
    const leftTimestamp = Date.parse(left.updatedAtIso)
    const rightTimestamp = Date.parse(right.updatedAtIso)
    return (Number.isFinite(rightTimestamp) ? rightTimestamp : 0) -
      (Number.isFinite(leftTimestamp) ? leftTimestamp : 0)
  })
})

const helperActivity = useThreadHelperActivity(catalogThreads, threadSourceById, boardManagedThreadIds, selectedThreadId)
const notificationThreads = helperActivity.threads
const threadHelpers = computed(() => collectThreadHelpers(notificationThreads.value, threadSourceById.value, boardManagedThreadIds.value))
function refreshHelperActivity() {
  const roots = [
    threadHelpers.value.ownerByChildId[selectedThreadId.value] || (threadHelpers.value.childIds.has(selectedThreadId.value) ? '' : selectedThreadId.value),
    ...boardActivity.value.filter((item) => ['running', 'paused', 'blocked', 'review', 'needs_input'].includes(item.status)).map((item) => item.threadId),
    ...notificationThreads.value.filter((thread) => thread.inProgress || pendingServerRequests.value.some((request) => request.threadId === thread.id))
      .map((thread) => threadHelpers.value.ownerByChildId[thread.id] || (threadHelpers.value.childIds.has(thread.id) ? '' : thread.id)),
  ]
  void helperActivity.refresh(roots, pendingServerRequests.value.map((request) => request.threadId))
}
const selectedHelperParentId = computed(() => {
  if (boardManagedThreadIds.value.includes(selectedThreadId.value)) return ''
  const parentId = threadHelpers.value.ownerByChildId[selectedThreadId.value]
    || threadSourceById.value[selectedThreadId.value]?.parentThreadId || selectedThread.value?.parentThreadId || ''
  return parentId === selectedThreadId.value ? '' : parentId
})
const selectedHelperBoard = computed(() => boardActivity.value.find((item) => item.threadId === selectedHelperParentId.value))

const shortcutThreadIds = computed(() => {
  if (hasVisibleThreadShortcutOrder.value) {
    return visibleThreadIdsForShortcuts.value
  }

  const ids: string[] = []
  const seen = new Set<string>()

  for (const threadId of pinnedThreadIds.value) {
    if (!threadId || seen.has(threadId)) continue
    seen.add(threadId)
    ids.push(threadId)
  }

  for (const group of projectGroups.value) {
    for (const thread of group.threads) {
      if (!thread.id || seen.has(thread.id)) continue
      seen.add(thread.id)
      ids.push(thread.id)
    }
  }

  return ids
})

const isHomeRoute = computed(() => route.name === 'home')
const isScheduledRoute = computed(() => route.name === 'scheduled')
const isBoardsRoute = computed(() => route.name === 'boards' || route.name === 'board')
const isBoardOverview = computed(() => route.name === 'boards' && !routeBoardProjectPath.value)
const isSkillsRoute = computed(() => route.name === 'skills')
const isMcpRoute = computed(() => route.name === 'mcps')
const isPluginsRoute = computed(() => route.name === 'plugins')
const isVoiceRoute = computed(() => route.name === 'voice')
const routeVoiceCode = computed(() => typeof route.params.code === 'string' ? route.params.code : '')

watch(
  isHomeRoute,
  (isHome) => {
    if (isHome && selectedThreadId.value) {
      void selectThread('')
    }
  },
  { immediate: true, flush: 'sync' },
)

const selectedThreadProjectLabel = computed(() => {
  if (isHomeRoute.value || isScheduledRoute.value || isBoardsRoute.value || isSkillsRoute.value || isMcpRoute.value || isPluginsRoute.value) return ''
  const thread = selectedThread.value
  if (!thread) return ''
  return projectDisplayNameById.value[thread.projectName] ?? thread.projectName
})
const activeProjectBoard = computed(() => projectBoardSnapshot.value.boards.find((board) => board.id === routeBoardId.value) ?? null)
const activeProjectBoardFeature = computed(() => projectBoardSnapshot.value.cards.find((card) => card.id === routeFeatureId.value && card.boardId === activeProjectBoard.value?.id && !card.parentCardId))
const contentProjectLabel = computed(() => activeProjectBoard.value?.projectName || selectedThreadProjectLabel.value)
const contentProjectPath = computed(() => activeProjectBoard.value?.projectPath || selectedThread.value?.cwd || '')
const contentTitle = computed(() => {
  if (isScheduledRoute.value) return 'Scheduled tasks'
  if (isBoardsRoute.value) return isBoardOverview.value ? 'Work overview' : activeProjectBoard.value?.name ?? 'Project boards'
  if (isSkillsRoute.value) return 'Skills'
  if (isMcpRoute.value) return 'MCPs'
  if (isPluginsRoute.value) return 'Plugins'
  if (isHomeRoute.value) return 'New thread'
  if (isVoiceRoute.value) return 'Voice'
  return selectedChatFeature.value?.title || (selectedChatBoard.value ? `${selectedChatBoard.value.name} · Planning` : selectedThread.value?.title) || 'Choose a thread'
})
// Phones: the chat scrolls under a floating header, unless board or helper notes sit above it.
const phoneHeaderOverlay = computed(() => isMobile.value && route.name === 'thread'
  && !selectedHelperParentId.value && !selectedChatBoard.value && !sourceChatBoard.value)
const phoneHeaderBackThreadId = computed(() => route.name === 'thread' ? selectedHelperParentId.value : '')
const isChatRoute = computed(() => route.name === 'thread' && Boolean(selectedThreadId.value))
const { openChatDetails } = useChatDetailsSheet()
const threadDone = useThreadDone()
const isSelectedChatDone = computed(() => {
  const thread = selectedThread.value
  return Boolean(thread && threadDone.isDone(thread.id, thread.updatedAtIso))
})
const chatStatus = computed(() => {
  const thread = selectedThread.value
  if (route.name !== 'thread' || !thread) return null
  return chatHeaderStatus({
    needsInput: selectedThreadServerRequests.value.length > 0 || Boolean(selectedChatQuestion.value) || decisionCardThreadIds.value.includes(thread.id),
    inProgress: thread.inProgress,
    hasBackgroundTasks: thread.hasBackgroundTasks,
    // Unknown until the server answers; the header then keeps saying "Done" for a finished chat.
    done: threadDone.loaded.value ? isSelectedChatDone.value : undefined,
  })
})
const workspaceSummaryRef = ref<InstanceType<typeof WorkspaceSummaryButton> | null>(null)
/** Opens the sidebar on one of its cards, scrolled into view with a brief highlight: the first selector found. */
function revealSidebarCard(selectors: string[]): void {
  setSidebarCollapsed(false)
  // The phone drawer slides in first.
  window.setTimeout(() => {
    const section = selectors.map((selector) => document.querySelector<HTMLElement>(selector)).find(Boolean)
    if (!section) return
    section.scrollIntoView({ block: 'center', behavior: 'smooth' })
    section.animate?.(
      [{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 2px transparent' }],
      { duration: 1800, easing: 'ease-out', delay: 250 },
    )
  }, isMobile.value ? 260 : 60)
}

/** "See usage": the usage section for the composer's provider. */
function showUsage(): void {
  revealSidebarCard([composerProvider.value === 'anthropic' ? '.claude-usage' : '.provider-status-stack .rate-limits', '.provider-status-stack'])
}

/** The inbox's health card: the Accounts card, where Codex and Claude sign in. */
function showAccounts(): void {
  revealSidebarCard(['.provider-accounts', '.provider-status-stack'])
}

// Phones reach the workspace summary from the chat's "⋯" sheet.
function openPhoneWorkspaceSummary(): void {
  chatBoardMenuOpen.value = false
  void nextTick(() => workspaceSummaryRef.value?.openSummary())
}
const filteredMessages = computed(() => {
  const recoveredConnectionFailureIds = findRecoveredConnectionFailureIds(messages.value)
  return messages.value.filter((message) =>
    !recoveredConnectionFailureIds.has(message.id) &&
    shouldShowConversationMessage(message),
  )
})
const latestTurnReviewChanges = computed(() => {
  const latestTurnIndex = messages.value.reduce((latest, message) => {
    return typeof message.turnIndex === 'number' && Number.isFinite(message.turnIndex)
      ? Math.max(latest, message.turnIndex)
      : latest
  }, -1)
  if (latestTurnIndex < 0) return null
  return messages.value.find((message) => (
    message.turnIndex === latestTurnIndex && message.reviewChanges
  ))?.reviewChanges ?? null
})
const workspaceReviewOpen = ref(false)
const showWorkspaceSummary = computed(() => Boolean(
  !isHomeRoute.value
  && !isScheduledRoute.value
  && !isBoardsRoute.value
  && !isSkillsRoute.value
  && !isMcpRoute.value
  && !isPluginsRoute.value
  && selectedThreadId.value
  && selectedThread.value?.cwd?.trim(),
))
watch(
  () => [selectedThreadId.value, showWorkspaceSummary.value] as const,
  ([threadId, showSummary], [previousThreadId]) => {
    if (!showSummary || threadId !== previousThreadId) workspaceReviewOpen.value = false
  },
)
const liveOverlay = computed(() => selectedLiveOverlay.value)
const composerTurnActivityLabel = computed(() => liveOverlay.value?.activityLabel ?? 'Thinking')
const composerThreadContextId = computed(() => (isHomeRoute.value ? '__new-thread__' : selectedThreadId.value))
const composerBackgroundTasks = computed(() => (isHomeRoute.value ? [] : selectedThreadBackgroundTasks.value))
const composerThreadTokenUsage = computed(() => (isHomeRoute.value ? null : selectedThreadTokenUsage.value))
const composerCwd = computed(() => {
  if (isHomeRoute.value) return newThreadCwd.value.trim()
  return selectedThread.value?.cwd?.trim() ?? ''
})
// A chat keeps its provider: Codex chats offer Codex models, Claude chats Claude models.
const composerProvider = computed<ChatProvider>(() => (isHomeRoute.value || !selectedThreadId.value)
  ? providerForModelId(selectedModelId.value, availableModels.value)
  : providerForThreadId(selectedThreadId.value))
const composerModelIds = computed(() => (isHomeRoute.value || !selectedThreadId.value)
  ? availableModelIds.value
  : availableModelIds.value.filter((id) => providerForModelId(id, availableModels.value) === composerProvider.value))
const modelLabelsById = computed(() =>
  Object.fromEntries(availableModels.value.map((model) => [model.id, model.label])))
const composerThreadMentions = computed<ThreadMentionParam[]>(() => {
  const mentions: ThreadMentionParam[] = []
  const seen = new Set<string>()
  for (const group of projectGroups.value) {
    for (const thread of group.threads) {
      if (!thread.id || seen.has(thread.id)) continue
      seen.add(thread.id)
      mentions.push({
        id: thread.id,
        name: thread.title || thread.preview || 'Untitled chat',
        path: `thread://${thread.id}`,
      })
    }
  }
  return mentions
})
const selectedAutomationProposals = computed(() =>
  automationSnapshot.value.proposals.filter(
    (proposal) => proposal.status !== 'dismissed' && proposal.threadId === selectedThreadId.value,
  ).sort(
    (a, b) => Date.parse(a.createdAtIso) - Date.parse(b.createdAtIso),
  ),
)
const automationUnreadRunCount = computed(() =>
  automationSnapshot.value.runs.filter((run) => run.unread && !run.archived).length,
)
const projectBoardAttention = computed(() => projectBoardSnapshot.value.questions
  .filter((question) => question.status === 'open')
  .map((question) => {
    const card = projectBoardSnapshot.value.cards.find((entry) => entry.id === question.cardId)
    const feature = card?.type === 'feature' || card?.type === 'qa_batch'
      ? card
      : projectBoardSnapshot.value.cards.find((entry) => entry.id === card?.parentCardId)
    return {
      questionId: question.id,
      boardId: question.boardId,
      featureId: feature?.id ?? question.cardId,
      title: feature?.title ?? card?.title ?? 'Feature needs your input',
      prompt: question.prompt,
      createdAtIso: question.createdAtIso,
    }
  }))
const isSelectedThreadInProgress = computed(() => !isHomeRoute.value && selectedThread.value?.inProgress === true)
const newThreadFolderOptions = computed(() => {
  const options: Array<{ value: string; label: string }> = []
  const seenCwds = new Set<string>()

  for (const group of projectGroups.value) {
    const cwd = group.threads[0]?.cwd?.trim() ?? ''
    if (!cwd || seenCwds.has(cwd)) continue
    seenCwds.add(cwd)
    options.push({
      value: cwd,
      label: projectDisplayNameById.value[group.projectName] ?? group.projectName,
    })
  }

  const selectedCwd = newThreadCwd.value.trim()
  if (selectedCwd && !seenCwds.has(selectedCwd)) {
    options.unshift({
      value: selectedCwd,
      label: getPathLeafName(selectedCwd),
    })
  }

  return options
})
const projectBoardProjectOptions = computed(() => newThreadFolderOptions.value.map((option) => ({
  path: option.value,
  name: option.label,
})))
onMounted(() => {
  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener('keyup', onWindowKeyUp)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('pageshow', onAppResume)
  document.addEventListener('visibilitychange', onAppResume)
  void initialize()
  startAutomations()
  startProjectBoards()
  void loadHomeDirectory()
  void refreshDefaultProjectName()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onWindowKeyDown)
  window.removeEventListener('keyup', onWindowKeyUp)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('pageshow', onAppResume)
  document.removeEventListener('visibilitychange', onAppResume)
  disposePinnedThreads()
  stopAutomations()
  stopProjectBoards()
  stopPolling()
})

function onAppResume(): void {
  if (document.visibilityState !== 'visible') return
  const now = Date.now()
  if (now - lastAppResumeRefreshAt < 750) return
  lastAppResumeRefreshAt = now
  void refreshThreadReadState()
  void refreshFastModePreference()
  void refreshPinnedThreads()
  void refreshAutomations()
  void refreshProjectBoards()
}

function onSkillsChanged(): void {
  void refreshSkills(composerCwd.value, composerProvider.value)
}

function onPluginsChanged(): void {
  void refreshSkills(composerCwd.value, composerProvider.value)
}

function onProvidersChanged(): void {
  void refreshModelPreferences()
  void refreshAccountRateLimits()
  void refreshProviderHealth()
}

function openChatSearch(): void {
  isChatSearchOpen.value = true
  if (isMobile.value) setSidebarCollapsed(true)
}

function closeChatSearch(): void {
  isChatSearchOpen.value = false
}

function toggleSidebarTools(): void {
  setSidebarToolsOpen(!isSidebarToolsOpen.value)
}

function setSidebarToolsOpen(nextValue: boolean): void {
  if (isSidebarToolsOpen.value === nextValue) return
  isSidebarToolsOpen.value = nextValue
  saveSidebarToolsOpen(nextValue)
  if (nextValue) void refreshFastModePreference()
}

function openSkillsHub(): void {
  setSidebarToolsOpen(true)
  void router.push({ name: 'skills' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function openScheduledHub(): void {
  setSidebarToolsOpen(true)
  void router.push({ name: 'scheduled' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function openBoardsHub(): void {
  void router.push({ name: 'boards' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function openProjectBoardProject(projectPath: string): void {
  const boards = projectBoardSnapshot.value.boards.filter((board) => board.projectPath === projectPath)
  const board = boards.find((entry) => entry.isDefault) ?? boards[0]
  void router.push(board ? { name: 'board', params: { boardId: board.id } } : { name: 'boards', query: { project: projectPath } })
}

function openProjectBoard(boardId: string): void {
  if (!boardId) return
  void router.push({ name: 'board', params: { boardId } })
  if (isMobile.value) setSidebarCollapsed(true)
}

function setProjectBoardFeature(featureId: string, boardId = routeBoardId.value, questionId = ''): void {
  if (!boardId) return
  void router.replace({
    name: 'board',
    params: { boardId },
    query: featureId ? { feature: featureId, ...(questionId ? { question: questionId } : {}) } : {},
  })
}

function openProjectBoardQuestion(payload: { boardId: string; featureId: string; questionId: string }): void {
  void router.push({
    name: 'board',
    params: { boardId: payload.boardId },
    query: { feature: payload.featureId, question: payload.questionId },
  })
  if (isMobile.value) setSidebarCollapsed(true)
}

async function onEnsureProjectBoard(input: ProjectBoardCreateInput): Promise<void> {
  const next = await ensureProjectBoard(input)
  const board = next.boards.find((entry) => entry.projectPath === input.projectPath && entry.isDefault)
    ?? next.boards.find((entry) => entry.projectPath === input.projectPath)
  if (board) openProjectBoard(board.id)
}

async function onCreateProjectBoard(input: ProjectBoardCreateInput): Promise<void> {
  const previousIds = new Set(projectBoardSnapshot.value.boards.map((board) => board.id))
  const next = await createProjectBoard(input)
  const created = next.boards.find((board) => !previousIds.has(board.id))
  if (created) openProjectBoard(created.id)
}

async function onCreateProjectBoardCard(input: ProjectBoardCardCreateInput): Promise<void> {
  const previousIds = new Set(projectBoardSnapshot.value.cards.map((card) => card.id))
  const next = await createProjectBoardCard(input)
  const created = next.cards.find((card) => !previousIds.has(card.id))
  if (created) setProjectBoardFeature(created.id, created.boardId)
}

async function onAddProjectBoardComment(cardId: string, text: string): Promise<void> {
  await addProjectBoardComment(cardId, { text })
}

async function onAnswerProjectBoardQuestion(questionId: string, answer: string): Promise<void> {
  await answerProjectBoardQuestion(questionId, { answer })
}

async function onStartProjectBoardFeature(featureId: string, allowWorkspaceWrite: boolean, mode: 'plan' | 'execute' = 'execute', executionAccess?: ProjectBoardExecutionAccess): Promise<void> {
  requestBrowserTurnNotificationsPermission()
  const origin = route.fullPath
  const snapshot = await startProjectBoardFeature(featureId, allowWorkspaceWrite, mode, executionAccess)
  if (route.fullPath !== origin) return
  const feature = snapshot.cards.find((card) => card.id === featureId)
  if (feature?.threadId) onSelectThread(feature.threadId)
  else pendingLeadNavigation.value = { featureId, route: origin }
}

function openLinkedFeature(): void {
  if (!selectedChatBoard.value) return
  if (selectedChatFeature.value) setProjectBoardFeature(selectedChatFeature.value.id, selectedChatBoard.value.id)
  else openProjectBoard(selectedChatBoard.value.id)
}

async function onSubmitQuestionAnswer(threadId: string, text: string): Promise<void> {
  if (threadId !== selectedThreadId.value) throw new Error('Open the question’s chat before answering.')
  requestBrowserTurnNotificationsPermission()
  if (selectedChatBoard.value) {
    await onSubmitBoardChatMessage({ text, imageUrls: [], fileAttachments: [], responseTextAnnotations: [], skills: [], plugins: [], threads: [], mode: 'steer' })
  } else await sendQuestionAnswer(threadId, text)
}

async function onSubmitBoardChatMessage(payload: SubmitPayload): Promise<void> {
  const threadId = selectedThreadId.value
  if (!selectedChatBoard.value || boardChatSendDisabled.value) throw new Error('Resolve the request or choose how to continue before sending.')
  const options = { expectedTurnId: selectedChatIsRunning.value ? selectedThreadActiveTurnId.value : undefined,
    mode: boardReplyMode.value, allowWorkspaceWrite: boardReplyWrite.value, executionAccess: chatExecutionAccess.value }
  const prepared = await prepareThreadMessageInput(threadId, payload)
  requestBrowserTurnNotificationsPermission()
  try { await sendProjectBoardChatMessage(threadId, { ...prepared, ...options, clientUserMessageId: crypto.randomUUID() }) }
  catch (error) { clearProjectBoardError(); throw error }
}

function openTrackFeature(): void {
  chatBoardMenuOpen.value = false
  clearProjectBoardError()
  if (trackSourceThreadId.value !== selectedThreadId.value || !projectBoardSnapshot.value.cards.some((card) => card.id === trackCreatedFeatureId.value)) trackCreatedFeatureId.value = ''
  trackSourceThreadId.value = selectedThreadId.value
  trackProjectPath.value = selectedThread.value?.cwd || newThreadCwd.value
  const draft = composerDraftStore.draftFor(selectedThreadId.value)
  trackInitialBrief.value = [draft.text.trim(), ...draft.responseTextAnnotations.map((selection) =>
    [selection.text.trim(), selection.annotation?.trim()].filter(Boolean).join('\n'))]
    .filter(Boolean).join('\n\n').slice(0, 12000)
  trackFeatureOpen.value = true
}

function openChatProjectBoard(): void {
  chatBoardMenuOpen.value = false
  if (selectedChatBoard.value) openProjectBoard(selectedChatBoard.value.id)
  else if (sourceChatBoard.value) openProjectBoard(sourceChatBoard.value.id)
  else openProjectBoardProject(selectedThread.value?.cwd || newThreadCwd.value)
}

function openTrackProjectPlan(brief: string, boardId = ''): void {
  trackFeatureOpen.value = false
  if (boardId) {
    openBoardPlanner(boardId)
  } else openChatBoardPlan()
  boardPlanSourceThreadId.value = trackSourceThreadId.value
  if (!boardId) boardPlanProjectPath.value = trackProjectPath.value
  boardPlanInitialText.value = brief.trim()
}

async function onTrackFeature(draft: ProjectBoardCardCreateInput): Promise<void> {
  let boardId = draft.boardId
  if (!boardId) {
    const projectName = projectBoardProjectOptions.value.find((project) => project.path === trackProjectPath.value)?.name
      || trackProjectPath.value.split('/').filter(Boolean).at(-1) || 'Project'
    const snapshot = await ensureProjectBoard({ projectPath: trackProjectPath.value, projectName })
    boardId = snapshot.boards.find((board) => board.projectPath === trackProjectPath.value && board.isDefault)?.id || ''
    if (!boardId) throw new Error('Could not find the project board.')
  }
  if (!trackCreatedFeatureId.value) {
    const previousIds = new Set(projectBoardSnapshot.value.cards.map((card) => card.id))
    const snapshot = await createProjectBoardCard({ ...draft, boardId })
    trackCreatedFeatureId.value = snapshot.cards.find((card) => !previousIds.has(card.id))?.id || ''
    if (!trackCreatedFeatureId.value) throw new Error('Could not find the new feature.')
  } else {
    await updateProjectBoardCard(trackCreatedFeatureId.value, { title: draft.title || undefined, description: draft.description,
      assignedAgentId: draft.assignedAgentId, model: draft.model, reasoningEffort: draft.reasoningEffort })
  }
  await onStartProjectBoardFeature(trackCreatedFeatureId.value, false, 'plan')
  trackCreatedFeatureId.value = ''
}

function openChatBoardPlan(): void {
  clearProjectBoardError()
  boardPlanTargetId.value = ''
  boardPlanSourceThreadId.value = selectedThreadId.value
  boardPlanProjectPath.value = selectedThread.value?.cwd || newThreadCwd.value
  boardPlanInitialText.value = ''
  boardPlanDialogOpen.value = true
}

function openBoardPlanner(boardId: string, projectPath = ''): void {
  clearProjectBoardError()
  const board = projectBoardSnapshot.value.boards.find((entry) => entry.id === boardId)
  boardPlanTargetId.value = boardId
  boardPlanSourceThreadId.value = board?.sourceThreadId || ''
  boardPlanProjectPath.value = board?.projectPath || projectPath
  boardPlanInitialText.value = projectBoardSnapshot.value.cards.some((card) => card.boardId === boardId && card.type === 'feature') ? '' : board?.plan || ''
  boardPlanDialogOpen.value = true
}

async function onPlanProjectBoard(draft: BoardPlanDraft): Promise<void> {
  let coordinatorAgentId = draft.team.coordinatorAgentId
  let boardId = draft.boardId
  if (!boardId) {
    const projectPath = await openProjectRoot(draft.projectPath, { createIfMissing: draft.createFolder })
    const previousIds = new Set(projectBoardSnapshot.value.boards.map((board) => board.id))
    const projectName = projectBoardProjectOptions.value.find((project) => project.path === projectPath)?.name || projectPath.split('/').filter(Boolean).at(-1) || 'Project'
    const snapshot = await createProjectBoard({ projectPath, projectName, name: draft.name, isDefault: !projectBoardSnapshot.value.boards.some((board) => board.projectPath === projectPath), ...draft.team })
    boardId = snapshot.boards.find((board) => !previousIds.has(board.id))?.id || ''
    if (!boardId) throw new Error('Could not find the new board.')
    // A retry after planning fails must reuse the board already created.
    boardPlanTargetId.value = boardId
  } else {
    const board = projectBoardSnapshot.value.boards.find((entry) => entry.id === boardId)
    if (!board) throw new Error('This board is no longer available.')
    const currentTeam = createBoardTeamDraft(projectBoardSnapshot.value.agents, board)
    const savedTeam = JSON.stringify(currentTeam)
    const plannedTeam = JSON.stringify(draft.team)
    if (plannedTeam !== draft.teamBaseFingerprint && plannedTeam !== savedTeam) {
      if (savedTeam !== draft.teamBaseFingerprint) throw new Error('Team settings changed while this plan was open. Close and reopen planning to load them; your goal text is kept.')
      await updateProjectBoard(boardId, draft.team)
    } else if (plannedTeam === draft.teamBaseFingerprint) {
      coordinatorAgentId = currentTeam.coordinatorAgentId
    }
  }
  requestBrowserTurnNotificationsPermission()
  await planProjectBoard(boardId, { plan: draft.plan, sourceThreadId: draft.sourceThreadId, coordinatorAgentId, model: draft.model, reasoningEffort: draft.reasoningEffort })
  openProjectBoard(boardId)
}

function openMcpHub(): void {
  setSidebarToolsOpen(true)
  void router.push({ name: 'mcps' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function openPluginsHub(): void {
  setSidebarToolsOpen(true)
  void router.push({ name: 'plugins' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function onSelectThread(threadId: string, boardId?: string): void {
  if (!threadId) return
  if (isMobile.value) setSidebarCollapsed(true)
  if (route.name === 'thread' && routeThreadId.value === threadId && (!boardId || route.query.board === boardId)) return
  void router.push({ name: 'thread', params: { threadId }, ...(boardId ? { query: { board: boardId } } : {}) })
}

async function onSelectSearchThread(thread: UiThread): Promise<void> {
  closeChatSearch()
  const loadThread = selectThreadFromSearch(thread)
  if (route.name !== 'thread' || routeThreadId.value !== thread.id) {
    await router.push({ name: 'thread', params: { threadId: thread.id } })
  }
  if (isMobile.value) setSidebarCollapsed(true)
  await loadThread
}

function onArchiveThread(threadId: string): void {
  void archiveThreadById(threadId)
}

function onRenameThread(payload: { threadId: string; name: string }): void {
  const feature = projectBoardSnapshot.value.cards.find((card) => card.type === 'feature' && card.threadId === payload.threadId)
  if (feature) void updateProjectBoardCard(feature.id, { title: payload.name }).catch(() => {})
  else void renameThread(payload.threadId, payload.name)
}

function onShortcutThreadsChange(threadIds: string[]): void {
  hasVisibleThreadShortcutOrder.value = true
  visibleThreadIdsForShortcuts.value = [...threadIds]
}

async function onStartNewThread(projectName: string): Promise<void> {
  const projectGroup = projectGroups.value.find((group) => group.projectName === projectName)
  const projectCwd = projectGroup?.threads[0]?.cwd?.trim() ?? ''
  if (projectCwd) {
    newThreadCwd.value = projectCwd
    saveNewThreadCwd(projectCwd)
  }
  if (isMobile.value) setSidebarCollapsed(true)
  if (!isHomeRoute.value) {
    await router.push({ name: 'home' })
  }
  focusComposerSoon()
}

async function onStartNewThreadFromToolbar(): Promise<void> {
  if (!newThreadCwd.value.trim()) {
    const cwd = selectedThread.value?.cwd?.trim() ?? ''
    if (cwd) {
      newThreadCwd.value = cwd
      saveNewThreadCwd(cwd)
    }
  }
  if (isMobile.value) setSidebarCollapsed(true)
  if (!isHomeRoute.value) {
    await router.push({ name: 'home' })
  }
  focusComposerSoon()
}

/** `oneTap`: tapping a project starts the chat at once (auto-send on); otherwise it only picks the folder. */
type VoiceBanner = { draftKey: string; heard: string; note?: string; projectChoices: VoiceProjectOption[]; code?: string; oneTap?: boolean }
const voiceBanner = ref<VoiceBanner | null>(null)
const visibleVoiceBanner = computed(() => voiceBanner.value?.draftKey === composerThreadContextId.value ? voiceBanner.value : null)
/** A send or new chat the server is doing for a voice command: shown with its countdown above the composer. */
const voiceDelivery = ref<{ draftKey: string; result: VoiceStoredResult } | null>(null)
const visibleVoiceDelivery = computed(() => voiceDelivery.value?.draftKey === composerThreadContextId.value ? voiceDelivery.value : null)
const voiceStartBusy = ref(false)
let voiceSettingsRequest: ReturnType<typeof getVoiceSettings> | null = null

/** Whether a tap in a voice chooser sends at once (auto-send on). */
async function voiceTapSends(): Promise<boolean> {
  voiceSettingsRequest ??= getVoiceSettings()
  try {
    return (await voiceSettingsRequest).settings.autoSend
  } catch {
    voiceSettingsRequest = null
    return false
  }
}
const newThreadFolderPickerRef = ref<{ open: () => void } | null>(null)
const appliedVoiceLinks = new Set<string>()
let pendingVoiceAgent: VoiceAgent | null = null

function applyVoiceAgent(agent: VoiceAgent): void {
  const wanted: ChatProvider = agent === 'claude' ? 'anthropic' : 'openai'
  const modelId = modelForVoiceAgent(agent, selectedModelId.value, availableModels.value)
  if (modelId) void setSelectedModelId(modelId)
  // The model list may still be loading when the app opens from a notification.
  pendingVoiceAgent = modelId || providerForModelId(selectedModelId.value, availableModels.value) === wanted ? null : agent
}

watch(availableModels, () => {
  if (pendingVoiceAgent && isHomeRoute.value) applyVoiceAgent(pendingVoiceAgent)
})

// Sending (or clearing) the voice message ends the banner's job.
watch(
  () => (voiceBanner.value ? composerDraftStore.draftsByThreadId[voiceBanner.value.draftKey]?.text ?? '' : null),
  (text, previous) => {
    if (previous && !text?.trim()) voiceBanner.value = null
  },
)

type VoiceTarget = { route: 'thread'; threadId: string } | { route: 'home' }

const DELIVERY_NOTES: Partial<Record<string, string>> = {
  failed: "Couldn't send it. Check the message and tap Send.",
  cancelled: 'Cancelled · nothing was sent.',
}

/** Types a voice result's message in (with project and agent for a new chat) and shows where it came from. */
async function prefillFromVoiceResult(result: VoiceStoredResult, target: VoiceTarget, options: { note?: string; focus?: boolean } = {}): Promise<void> {
  const plan = planVoicePrefill(result, target)
  if (!plan) return
  composerDraftStore.setDraftText(plan.draftKey, plan.message)
  if (plan.cwd) onSelectNewThreadFolder(plan.cwd)
  if (plan.agent) applyVoiceAgent(plan.agent)
  // With auto-send on, a project chip starts the chat in one tap instead of the folder list opening.
  const oneTap = plan.projectChoices.length > 0 && Boolean(plan.message) && !result.draftOnly && await voiceTapSends()
  voiceBanner.value = {
    draftKey: plan.draftKey,
    heard: plan.banner.heard,
    note: options.note ?? plan.banner.note ?? DELIVERY_NOTES[result.delivery?.state ?? ''],
    projectChoices: plan.projectChoices,
    code: result.code,
    oneTap,
  }
  if (options.focus) {
    await nextTick()
    threadComposerRef.value?.focusComposer()
  } else if (plan.openProjectPicker && !oneTap) {
    await nextTick()
    newThreadFolderPickerRef.value?.open()
  } else {
    focusComposerSoon()
  }
}

function currentVoiceTarget(): VoiceTarget {
  return route.name === 'thread' && routeThreadId.value ? { route: 'thread', threadId: routeThreadId.value } : { route: 'home' }
}

/** Cancel or Edit on the countdown: the send was stopped, so the message is typed in instead. */
function onVoiceDeliveryStopped(payload: { result: VoiceStoredResult; edit: boolean }): void {
  voiceDelivery.value = null
  void prefillFromVoiceResult(payload.result, currentVoiceTarget(), { note: DELIVERY_NOTES.cancelled, focus: payload.edit })
}

function openVoiceChat(threadId: string): void {
  void router.push({ name: 'thread', params: { threadId } })
}

watch(() => voiceDelivery.value?.result, (result) => {
  const delivery = result?.delivery
  if (!result || !delivery) return
  // Didn't go out: hand the message back, typed in.
  if (delivery.state === 'failed') {
    voiceDelivery.value = null
    void prefillFromVoiceResult(result, currentVoiceTarget())
    return
  }
  // A new chat started from home: go and watch it.
  if (delivery.state === 'sent' && delivery.kind === 'new_chat' && delivery.threadId && voiceDelivery.value?.draftKey === NEW_THREAD_DRAFT_KEY && isHomeRoute.value) {
    voiceDelivery.value = { draftKey: delivery.threadId, result }
    openVoiceChat(delivery.threadId)
  }
})

/** Fills in the composer from a `?voice=<code>` link, then drops the code from the URL. */
async function applyVoiceLink(code: string, target: VoiceTarget): Promise<void> {
  const key = `${code}:${target.route}`
  if (appliedVoiceLinks.has(key)) return
  appliedVoiceLinks.add(key)
  const draftKey = target.route === 'thread' ? target.threadId : NEW_THREAD_DRAFT_KEY
  try {
    if (!isVoiceCode(code)) throw new Error('invalid')
    const result = await getVoiceResult(code)
    // The server is sending it (or has): show the countdown or the outcome, type nothing in.
    if (isDeliveryActive(result.delivery)) {
      voiceBanner.value = null
      voiceDelivery.value = { draftKey, result }
      return
    }
    await prefillFromVoiceResult(result, target)
  } catch {
    voiceBanner.value = { draftKey, heard: '', note: 'That voice link has expired. Say it again.', projectChoices: [] }
  } finally {
    if (voiceCodeFromQuery(route.query) === code) await router.replace({ query: queryWithoutVoice(route.query) })
  }
}

watch(
  () => [route.name, voiceCodeFromQuery(route.query), routeThreadId.value, selectedThreadId.value] as const,
  ([name, code, threadId, selectedId]) => {
    // An ?activity= link shows its voice result in the notification panel instead.
    if (!code || route.query.activity !== undefined) return
    if (name === 'home') void applyVoiceLink(code, { route: 'home' })
    // Wait until the chat is open; an unknown chat falls back home with the code kept.
    else if (name === 'thread' && threadId && selectedId === threadId) void applyVoiceLink(code, { route: 'thread', threadId })
  },
  { immediate: true },
)

let openingActivityLink = ''

/** `?activity=<section>[&voice=<code>]` opens the notification panel on that section. */
async function openActivityLink(link: ActivityLink): Promise<void> {
  const panel = notificationSettingsRef.value
  if (!panel || openingActivityLink === route.fullPath) return
  openingActivityLink = route.fullPath
  try {
    await router.replace({ query: queryWithoutActivityLink(route.query) })
  } finally {
    openingActivityLink = ''
  }
  let voice: VoiceActivityNote | null = null
  if (link.code) {
    try {
      if (!isVoiceCode(link.code)) throw new Error('invalid')
      voice = voiceActivityNote(await getVoiceResult(link.code))
    } catch {
      voice = EXPIRED_VOICE_NOTE
    }
  }
  panel.openActivityCenter({ focus: link.focus, voice, card: link.card })
}

watch(
  () => [activityLinkFromQuery(route.query), notificationSettingsRef.value] as const,
  ([link, panel]) => {
    if (link && panel) void openActivityLink(link)
  },
  { immediate: true },
)

function onChooseVoiceProject(projectId: string): void {
  onSelectNewThreadFolder(projectId)
  if (voiceBanner.value) voiceBanner.value = { ...voiceBanner.value, projectChoices: [] }
}

/** One tap on a project: the server starts the chat with the spoken message (after the undo window). */
async function onStartVoiceProject(projectId: string): Promise<void> {
  const banner = voiceBanner.value
  if (!banner?.code || voiceStartBusy.value) return
  voiceStartBusy.value = true
  try {
    const result = await sendVoiceResult(banner.code, { projectId })
    composerDraftStore.setDraftText(NEW_THREAD_DRAFT_KEY, '')
    voiceBanner.value = null
    voiceDelivery.value = { draftKey: NEW_THREAD_DRAFT_KEY, result }
  } catch (error) {
    voiceBanner.value = { ...banner, note: error instanceof Error ? error.message : 'Could not start the chat.' }
  } finally {
    voiceStartBusy.value = false
  }
}

/** "Edit first": the chips only pick the folder, and the message is ready to edit. */
function onVoiceEditFirst(): void {
  if (voiceBanner.value) voiceBanner.value = { ...voiceBanner.value, oneTap: false }
  nextTick(() => threadComposerRef.value?.focusComposer())
}

function openNewThreadFolderPicker(): void {
  newThreadFolderPickerRef.value?.open()
}

function onSelectVoiceChat(payload: { threadId: string; code: string; carryMessage: boolean }): void {
  void router.push({ name: 'thread', params: { threadId: payload.threadId }, query: payload.carryMessage ? { voice: payload.code } : {} })
}

function onNavigateVoiceResult(path: string): void {
  void router.push(path.replace(/^\/#/u, ''))
}

function focusComposerSoon(): void {
  if (isMobile.value) return
  nextTick(() => {
    window.requestAnimationFrame(() => {
      threadComposerRef.value?.focusComposer()
    })
  })
}

function onRenameProject(payload: { projectName: string; displayName: string }): void {
  renameProject(payload.projectName, payload.displayName)
}

function onRemoveProject(projectName: string): void {
  removeProject(projectName)
}

function onReorderProject(payload: { projectName: string; toIndex: number }): void {
  reorderProject(payload.projectName, payload.toIndex)
}

function onReorderThread(payload: { threadId: string; toIndex: number; projectName?: string; threadIds?: string[] }): void {
  reorderThread(payload.threadId, payload.toIndex, payload.projectName ?? '', payload.threadIds)
}

function onUpdateThreadScrollState(payload: { threadId: string; state: ThreadScrollState }): void {
  setThreadScrollState(payload.threadId, payload.state)
}

function onRespondServerRequest(payload: { id: number; result?: unknown; error?: { code?: number; message: string } }): void {
  void respondToPendingServerRequest(payload)
}

function onCreateAutomation(draft: AutomationDraft): void {
  void createAutomation(draft)
}

function onUpdateAutomation(id: string, changes: Partial<AutomationDraft>): void {
  void updateAutomation(id, changes)
}

function onDeleteAutomation(id: string): void {
  void removeAutomation(id)
}

function onRunAutomation(id: string): void {
  requestBrowserTurnNotificationsPermission()
  void runAutomationNow(id)
}

function onUpdateAutomationRun(id: string, changes: { unread?: boolean; archived?: boolean }): void {
  void updateAutomationRun(id, changes)
}

function onResolveAutomationProposal(id: string, accept: boolean): void {
  void resolveAutomationProposal(id, accept)
}

function setSidebarCollapsed(nextValue: boolean): void {
  if (isSidebarCollapsed.value === nextValue) return
  isSidebarCollapsed.value = nextValue
  saveSidebarCollapsed(nextValue)
}

function onWindowKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Meta') {
    isCommandKeyHeld.value = true
  }
  if (event.defaultPrevented) return
  if (!event.ctrlKey && !event.metaKey) return
  if (event.shiftKey || event.altKey) return

  if (event.key.toLowerCase() === 'k') {
    event.preventDefault()
    if (!event.repeat) openChatSearch()
    return
  }

  if (event.key.toLowerCase() === 'j') {
    event.preventDefault()
    if (!event.repeat) {
      const isOpen = notificationSettingsRef.value?.toggleActivityCenter()
      if (isOpen === false) focusComposerSoon()
    }
    return
  }

  if (event.key.toLowerCase() === 'u') {
    event.preventDefault()
    if (!event.repeat) {
      threadComposerRef.value?.toggleDictation()
    }
    return
  }

  const shortcutIndex = getThreadShortcutIndex(event)
  if (shortcutIndex >= 0) {
    if (notificationSettingsRef.value?.isActivityCenterOpen()) {
      const selected = notificationSettingsRef.value.selectActivityShortcut(shortcutIndex)
      if (selected) event.preventDefault()
      return
    }
    const threadId = shortcutThreadIds.value[shortcutIndex]
    if (!threadId) return
    event.preventDefault()
    onSelectThread(threadId)
    return
  }

  if (event.key.toLowerCase() === 'b') {
    if (event.isComposing || document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return
    event.preventDefault()
    if (!event.repeat) openBoardsHub()
  }
}

function onWindowKeyUp(event: KeyboardEvent): void {
  if (event.key === 'Meta') {
    isCommandKeyHeld.value = false
  }
}

function onWindowBlur(): void {
  isCommandKeyHeld.value = false
}

function getThreadShortcutIndex(event: KeyboardEvent): number {
  const match = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)
  return match ? Number(match[1]) - 1 : -1
}

function onAddResponseAnnotation(annotation: ResponseTextAnnotation): void {
  threadComposerRef.value?.addResponseAnnotation(annotation)
}

function onSubmitThreadMessage(payload: { text: string; imageUrls: string[]; fileAttachments: Array<{ label: string; path: string; fsPath: string }>; responseTextAnnotations: ResponseTextAnnotation[]; skills: Array<{ name: string; path: string }>; plugins: PluginMentionParam[]; threads: ThreadMentionParam[]; mode: 'steer' | 'queue' }): void {
  requestBrowserTurnNotificationsPermission()
  const text = payload.text
  if (isHomeRoute.value) {
    void submitFirstMessageForNewThread(
      text,
      payload.imageUrls,
      payload.skills,
      payload.fileAttachments,
      payload.responseTextAnnotations,
      payload.plugins,
      payload.threads,
    )
    return
  }
  void sendMessageToSelectedThread(
    text,
    payload.imageUrls,
    payload.skills,
    payload.mode,
    payload.fileAttachments,
    payload.responseTextAnnotations,
    payload.plugins,
    payload.threads,
  )
}

async function onSetGoal(payload: { objective: string }): Promise<void> {
  const objective = payload.objective.trim()
  if (!objective) return

  requestBrowserTurnNotificationsPermission()
  if (isHomeRoute.value) {
    try {
      const threadId = await createThreadWithGoal(objective, newThreadCwd.value)
      if (!threadId) return
      await router.replace({ name: 'thread', params: { threadId } })
    } catch {
      // Error is already reflected in shared state.
    }
    return
  }

  try {
    await setGoalForSelectedThread(objective)
  } catch {
    // Error is already reflected in shared state.
  }
}

function onClearGoal(): void {
  if (isHomeRoute.value) return
  void clearGoalForSelectedThread()
}

function onUpdateGoalStatus(payload: { status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete' }): void {
  if (isHomeRoute.value) return
  void updateSelectedThreadGoalStatus(payload.status)
}

function onSelectNewThreadFolder(cwd: string): void {
  const nextCwd = cwd.trim()
  projectRegistrationError.value = ''
  projectRegistrationRequest.value = null
  newThreadCwd.value = nextCwd
  saveNewThreadCwd(nextCwd)
}

async function onAddNewProject(rawInput: string, retry = false): Promise<void> {
  const normalizedInput = rawInput.trim()
  if (projectRegistrationBusy.value || (!retry && !normalizedInput) || (retry && !projectRegistrationRequest.value)) return
  projectRegistrationBusy.value = true
  projectRegistrationError.value = ''

  try {
    if (!retry) {
      projectRegistrationRequest.value = null
      const isPath = looksLikePath(normalizedInput)
      const baseDir = isPath ? '' : await resolveProjectBaseDirectory()
      if (!isPath && !baseDir) throw new Error('Choose a folder first, then try creating the project again.')
      projectRegistrationRequest.value = {
        path: isPath ? normalizedInput : joinPath(baseDir, normalizedInput),
        createIfMissing: !isPath,
        label: isPath ? '' : normalizedInput,
      }
    }
    const request = projectRegistrationRequest.value!
    const normalizedPath = await openProjectRoot(request.path, request)
    if (!normalizedPath) throw new Error('The project folder was not confirmed. Try again.')
    newThreadCwd.value = normalizedPath
    saveNewThreadCwd(normalizedPath)
    pinProjectToTop(getPathLeafName(normalizedPath))
    projectRegistrationRequest.value = null
    void refreshDefaultProjectName()
  } catch (error) {
    projectRegistrationError.value = error instanceof Error ? error.message : 'Could not open this project. Try again.'
  } finally {
    projectRegistrationBusy.value = false
  }
}

async function resolveProjectBaseDirectory(): Promise<string> {
  const baseDir = getProjectBaseDirectory()
  if (baseDir) return baseDir
  try {
    const loadedHomeDirectory = await getHomeDirectory()
    if (loadedHomeDirectory) {
      homeDirectory.value = loadedHomeDirectory
      return loadedHomeDirectory
    }
  } catch {
    // Fallback handled by empty return.
  }
  return ''
}

function looksLikePath(value: string): boolean {
  if (!value) return false
  if (value.startsWith('~/')) return true
  if (value.startsWith('/')) return true
  return /^[a-zA-Z]:[\\/]/.test(value)
}

async function refreshDefaultProjectName(): Promise<void> {
  const baseDir = getProjectBaseDirectory()
  if (!baseDir) {
    defaultNewProjectName.value = 'New Project (1)'
    return
  }

  try {
    const suggestion = await getProjectRootSuggestion(baseDir)
    defaultNewProjectName.value = suggestion.name || 'New Project (1)'
  } catch {
    defaultNewProjectName.value = 'New Project (1)'
  }
}

function getProjectBaseDirectory(): string {
  const selected = newThreadCwd.value.trim()
  if (selected) return getPathParent(selected)
  const first = newThreadFolderOptions.value[0]?.value?.trim() ?? ''
  if (first) return getPathParent(first)
  return homeDirectory.value.trim()
}

async function loadHomeDirectory(): Promise<void> {
  try {
    homeDirectory.value = await getHomeDirectory()
  } catch {
    homeDirectory.value = ''
  }
}

function getPathParent(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const slashIndex = trimmed.lastIndexOf('/')
  if (slashIndex <= 0) return ''
  return trimmed.slice(0, slashIndex)
}

function getPathLeafName(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const slashIndex = trimmed.lastIndexOf('/')
  if (slashIndex < 0) return trimmed
  return trimmed.slice(slashIndex + 1)
}

function joinPath(parent: string, child: string): string {
  const normalizedParent = parent.trim().replace(/\/+$/, '')
  const normalizedChild = child.trim().replace(/^\/+/, '')
  if (!normalizedParent || !normalizedChild) return ''
  return `${normalizedParent}/${normalizedChild}`
}

function onSelectModel(modelId: string): void {
  void setSelectedModelId(modelId)
}

function onSelectReasoningEffort(effort: ReasoningEffort | ''): void {
  void setSelectedReasoningEffort(effort)
}

function onInterruptTurn(): void {
  if (selectedChatFeature.value && selectedChatIsRunning.value) {
    void stopProjectBoardFeature(selectedChatFeature.value.id, selectedChatRun.value?.id).catch(() => {})
  } else void interruptSelectedThreadTurn()
}

function onRollback(payload: { turnIndex: number }): void {
  void rollbackSelectedThread(payload.turnIndex)
}

async function onForkThread(payload: { turnIndex: number; target: 'workspace' | 'worktree' }): Promise<void> {
  try {
    const threadId = await continueSelectedThreadInNewChat(payload.turnIndex, payload.target)
    if (!threadId) return
    await router.replace({ name: 'thread', params: { threadId } })
  } catch {
    // Error is already reflected in shared state.
  }
}

function loadSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1'
}

function saveSidebarCollapsed(value: boolean): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, value ? '1' : '0')
}

function loadSidebarToolsOpen(): boolean {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(SIDEBAR_TOOLS_OPEN_STORAGE_KEY) === '1'
}

function saveSidebarToolsOpen(value: boolean): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(SIDEBAR_TOOLS_OPEN_STORAGE_KEY, value ? '1' : '0')
}

function loadNewThreadCwd(): string {
  if (typeof window === 'undefined') return ''
  return window.localStorage.getItem(NEW_THREAD_CWD_STORAGE_KEY)?.trim() ?? ''
}

function saveNewThreadCwd(value: string): void {
  if (typeof window === 'undefined') return
  const normalized = value.trim()
  if (!normalized) {
    window.localStorage.removeItem(NEW_THREAD_CWD_STORAGE_KEY)
    return
  }
  window.localStorage.setItem(NEW_THREAD_CWD_STORAGE_KEY, normalized)
}

function normalizeMessageType(rawType: string | undefined, role: string): string {
  const normalized = (rawType ?? '').trim()
  if (normalized.length > 0) {
    return normalized
  }
  return role.trim() || 'message'
}

function shouldShowConversationMessage(message: UiMessage): boolean {
  const type = normalizeMessageType(message.messageType, message.role)
  if (type === 'worked') return true
  if (type === 'turnActivity.live' || type === 'turnError.live' || type === 'agentReasoning.live') return false
  if (type === 'commandExecution') {
    const command = message.commandExecution
    if (!command) return false
    return command.status !== 'completed' || command.exitCode !== 0
  }
  if (type === 'mcpToolCall') {
    return Boolean(message.mcpApp) || message.toolCall?.status === 'failed'
  }
  if (type === 'webSearch' || type === 'collabAgentToolCall') {
    return message.toolCall?.status === 'failed'
  }
  if (type === 'fileChange' || type === 'contextCompaction') return false
  if (type === 'turnDiff') return (message.reviewChanges?.fileCount ?? 0) > 0
  return true
}

function findRecoveredConnectionFailureIds(items: UiMessage[]): Set<string> {
  const recoveredIds = new Set<string>()
  for (let failureIndex = 0; failureIndex < items.length; failureIndex += 1) {
    const failure = items[failureIndex]
    if (
      failure.toolCall?.status !== 'failed' ||
      failure.toolCall.statusLabel !== 'Connection issue'
    ) {
      continue
    }

    for (let candidateIndex = failureIndex + 1; candidateIndex < items.length; candidateIndex += 1) {
      const candidate = items[candidateIndex]
      if (candidate.turnId !== failure.turnId) {
        if (failure.turnId && candidate.turnId) break
        continue
      }
      if (
        candidate.toolCall?.status === 'completed' &&
        candidate.messageType === failure.messageType &&
        candidate.toolCall.kind === failure.toolCall.kind &&
        candidate.toolCall.label === failure.toolCall.label &&
        candidate.toolCall.detail === failure.toolCall.detail
      ) {
        recoveredIds.add(failure.id)
        break
      }
    }
  }
  return recoveredIds
}

async function initialize(): Promise<void> {
  // Open the requested chat independently of sidebar and account hydration.
  // A saved selection must never load a different conversation on reload.
  startPolling()
  const refresh = refreshAll({ loadSelectedThread: false })
  void refreshPinnedThreads()
  await syncThreadSelectionWithRoute(true)
  hasInitialized.value = true
  await refresh
  await syncThreadSelectionWithRoute()
}

async function syncThreadSelectionWithRoute(loadInitialMessages = false): Promise<void> {
  if (isRouteSyncInProgress.value) return
  isRouteSyncInProgress.value = true
  const requestedRoute = route.fullPath

  try {
    if (
      route.name === 'home'
      || route.name === 'scheduled'
      || route.name === 'boards'
      || route.name === 'board'
      || route.name === 'skills'
      || route.name === 'mcps'
      || route.name === 'plugins'
      || route.name === 'voice'
    ) {
      if (selectedThreadId.value !== '') {
        await selectThread('')
      }
      return
    }

    if (route.name === 'thread') {
      const threadId = routeThreadId.value
      if (!threadId) return

      if (!knownThreadIdSet.value.has(threadId)) {
        try {
          // A newly spawned child may not have reached the thread list yet.
          const thread = await getThreadSummary(threadId)
          if (route.fullPath === requestedRoute) await selectThreadFromSearch(thread)
        } catch {
          // Keep a voice code so its message still lands in the new-chat composer.
          if (route.fullPath === requestedRoute) await router.replace({ name: 'home', query: voiceQueryOnly(route.query) })
        }
        return
      }

      if (selectedThreadId.value !== threadId || loadInitialMessages) {
        await selectThread(threadId)
      }
      return
    }

  } finally {
    isRouteSyncInProgress.value = false
    if (route.fullPath !== requestedRoute) void syncThreadSelectionWithRoute()
  }
}

watch(
  () => [hasInitialized.value, composerCwd.value, composerProvider.value] as const,
  ([initialized, cwd, provider]) => { if (initialized) void refreshSkills(cwd, provider) },
)

watch(
  () =>
    [
      route.name,
      routeThreadId.value,
      isLoadingThreads.value,
      knownThreadIdSet.value.has(routeThreadId.value),
      selectedThreadId.value,
    ] as const,
  async () => {
    if (!hasInitialized.value) return
    await syncThreadSelectionWithRoute()
  },
)

watch(
  () => selectedThreadId.value,
  async (threadId) => {
    if (!hasInitialized.value) return
    if (isRouteSyncInProgress.value) return
    if (isHomeRoute.value || isScheduledRoute.value || isBoardsRoute.value || isSkillsRoute.value || isMcpRoute.value || isPluginsRoute.value || isVoiceRoute.value) return

    if (!threadId) {
      if (route.name !== 'home') {
        await router.replace({ name: 'home' })
      }
      return
    }

    if (route.name === 'thread' && routeThreadId.value === threadId) return
    await router.replace({ name: 'thread', params: { threadId } })
  },
)

watch(
  () => newThreadFolderOptions.value,
  (options) => {
    if (options.length === 0) {
      newThreadCwd.value = ''
      return
    }
    const hasSelected = options.some((option) => option.value === newThreadCwd.value)
    if (!hasSelected) {
      newThreadCwd.value = options[0].value
    }
    void refreshDefaultProjectName()
  },
  { immediate: true },
)

watch(
  () => newThreadCwd.value,
  () => {
    void refreshDefaultProjectName()
  },
)

watch(
  () => isScheduledRoute.value || isSkillsRoute.value || isMcpRoute.value || isPluginsRoute.value,
  (isToolsRoute) => {
    if (isToolsRoute) setSidebarToolsOpen(true)
  },
  { immediate: true },
)

watch(isMobile, (mobile) => {
  if (mobile && !isSidebarCollapsed.value) {
    setSidebarCollapsed(true)
  }
}, { immediate: true })

/** A to-do started from the inbox: a new chat in that folder, sent the way the new-chat screen sends one. */
async function startChatFromInbox(text: string, cwd: string): Promise<string> {
  requestBrowserTurnNotificationsPermission()
  if (cwd) onSelectNewThreadFolder(cwd)
  const threadId = await sendMessageToNewThread(text, cwd || newThreadCwd.value)
  if (threadId) await router.push({ name: 'thread', params: { threadId } })
  return threadId
}

async function submitFirstMessageForNewThread(
  text: string,
  imageUrls: string[] = [],
  skills: Array<{ name: string; path: string }> = [],
  fileAttachments: Array<{ label: string; path: string; fsPath: string }> = [],
  responseTextAnnotations: ResponseTextAnnotation[] = [],
  plugins: PluginMentionParam[] = [],
  threads: ThreadMentionParam[] = [],
): Promise<void> {
  try {
    const threadId = await sendMessageToNewThread(
      text,
      newThreadCwd.value,
      imageUrls,
      skills,
      fileAttachments,
      responseTextAnnotations,
      plugins,
      threads,
    )
    if (!threadId) return
    await router.replace({ name: 'thread', params: { threadId } })
  } catch {
    // Error is already reflected in state.
  }
}
</script>

<style scoped>
@reference "tailwindcss";

.sidebar-root {
  @apply min-h-full flex flex-col gap-2 select-none;
  padding: 12px 10px 14px;
}

.sidebar-root input,
.sidebar-root textarea {
  @apply select-text;
}

.content-root {
  @apply h-full min-h-0 w-full flex flex-col overflow-y-hidden overflow-x-visible;
  background: var(--content-bg);
  overscroll-behavior: none;
}

@media (min-width: 1280px) and (pointer: fine) {
  .content-root.has-workspace-review {
    padding-right: min(64rem, max(34rem, 46vw));
  }

  .content-root.has-board-detail {
    padding-right: min(42rem, 44vw);
  }
}

.sidebar-thread-controls-host {
  @apply px-0 pb-1;
}

.sidebar-primary-nav {
  @apply flex flex-col gap-1;
}

.sidebar-primary-link {
  @apply flex h-[38px] w-full items-center gap-2.5 border-0 bg-transparent px-2.5 text-left text-sm leading-6 font-normal transition;
  border-radius: 12px;
  color: var(--text-primary);
}

.sidebar-primary-link:hover {
  background: var(--sidebar-row-hover);
}

.sidebar-primary-link.is-active {
  background: var(--sidebar-row-active);
  box-shadow: var(--sidebar-row-active-shadow);
}

.sidebar-primary-link-icon {
  @apply h-[18px] w-[18px] shrink-0;
  color: var(--text-secondary);
}

.sidebar-primary-shortcut {
  @apply ml-auto rounded-md px-1.5 py-0.5 text-[10.5px] leading-none;
  background: var(--surface-hover);
  color: var(--text-tertiary);
}

/* Unread scheduled runs read in Claude's orange; boards that need you in amber. */
.sidebar-primary-count {
  @apply ml-auto min-w-5 rounded-full px-1.5 py-0.5 text-center text-[10.5px] font-semibold leading-none tabular-nums;
  background: var(--accent-soft);
  color: var(--accent-strong);
}

.sidebar-primary-count.is-attention {
  background: color-mix(in srgb, var(--status-attention) 16%, transparent);
  color: var(--status-attention);
}

.sidebar-bottom-stack {
  @apply mt-auto flex flex-col gap-2 pt-2;
}

.sidebar-tools {
  @apply flex flex-col gap-1;
}

.sidebar-tools-toggle {
  @apply flex h-8 w-full items-center justify-between border-0 bg-transparent px-2.5 text-left text-[13px] leading-6 font-medium transition;
  border-radius: 12px;
  color: var(--text-tertiary);
}

.sidebar-tools-toggle:hover {
  background: var(--sidebar-row-hover);
  color: var(--text-primary);
}

.sidebar-tools-toggle-icon {
  @apply h-4 w-4 shrink-0 transition-transform;
}

.sidebar-tools-toggle-icon[data-open='true'] {
  @apply rotate-180;
}

.sidebar-tools-panel {
  @apply flex flex-col gap-1;
}

.sidebar-tools-settings {
  @apply mt-2 flex flex-col gap-1;
}

.sidebar-tools-settings-label {
  @apply px-2.5 pb-0.5 text-[13px] font-medium leading-5;
  color: var(--text-tertiary);
}

.sidebar-rate-limits {
  @apply mx-0;
}

.sidebar-thread-controls-header-host {
  @apply ml-1;
}

.content-body {
  @apply flex-1 min-h-0 w-full flex flex-col gap-2 pt-1 pb-0 sm:pb-4 overflow-y-hidden overflow-x-visible;
  overscroll-behavior: none;
}

.content-error {
  @apply m-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700;
}

.content-grid {
  @apply flex-1 min-h-0 flex flex-col gap-2.5;
  overscroll-behavior: none;
}

.content-grid.voice-route { overflow-y: auto; }

.board-chat-context { flex: 0 0 auto; margin: 0 12px; padding: 8px 10px; border: 1px solid var(--border-soft); border-radius: 10px; color: var(--text-secondary); font-size: 12px; }
.helper-chat-context .board-chat-links > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.helper-chat-context .board-chat-links > button { flex-shrink: 0; min-height: 44px; }
.helper-chat-context p { white-space: normal; }
.source-board-heading { display: flex; align-items: center; gap: 8px; min-width: 0; }
.source-board-heading > svg { width: 15px; height: 15px; flex-shrink: 0; }
.source-board-heading > strong, .source-board-heading > label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-board-heading > button { flex-shrink: 0; color: var(--text-primary); }
.source-board-heading select { width: 100%; min-width: 0; padding: 5px; color: var(--text-primary); background: var(--surface-elevated); border: 1px solid var(--border-soft); border-radius: 5px; }
.board-chat-context.source-board-context > p { white-space: normal; font-size: 11px; }
.board-chat-links, .board-chat-reply-controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.board-chat-links svg { width: 14px; height: 14px; flex-shrink: 0; }
.board-chat-links .board-chat-feature { flex: 1; min-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-weight: 600; color: var(--text-primary); }
.board-chat-context button { cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.board-chat-status { color: var(--text-tertiary); }
.board-chat-context p[role="alert"] { white-space: normal; overflow-wrap: anywhere; }
.board-chat-context p { margin: 5px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.board-chat-context p.run-settings { white-space: normal; overflow: visible; }
.board-chat-mode, .board-chat-source { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.board-chat-mode { margin-top: 6px; }
.board-chat-mode label { display: flex; align-items: center; gap: 8px; }
.board-chat-mode select { min-height: 36px; padding: 4px 8px; color: var(--text-primary); background: var(--surface-elevated); border: 1px solid var(--border-soft); border-radius: 5px; }
.board-chat-mode > span { color: var(--text-tertiary); }
.board-chat-context p.board-chat-mode-help { white-space: normal; line-height: 1.5; }
.board-chat-reply-controls { margin-top: 6px; }
.board-chat-options summary { cursor: pointer; padding: 5px 0; }
.board-chat-reply-controls label { display: flex; align-items: center; gap: 6px; }
.board-chat-reply-controls select { padding: 4px; background: var(--surface-elevated); border: 1px solid var(--border-soft); border-radius: 5px; }
@media (max-width: 640px) { .source-board-heading select { min-height: 44px; font-size: 16px; } .board-chat-context.source-board-context { padding-bottom: 6px; } .board-chat-context { margin: 0 8px; padding: 0 8px; } .board-chat-context button, .board-chat-reply-controls label, .board-chat-options summary { min-height: 44px; }
  .board-chat-options summary { display: flex; align-items: center; gap: 4px; } .board-chat-reply-controls select, .board-chat-mode select { min-height: 44px; font-size: 16px; } .board-chat-context p { margin: 0; } }

.content-thread {
  @apply flex-1 min-h-0;
  overscroll-behavior: none;
}

.composer-with-queue {
  @apply w-full;
  overscroll-behavior: none;
}

.content-thread :deep(.conversation-list),
.composer-with-queue :deep(.queued-messages-inner),
.composer-with-queue :deep(.thread-composer-input) {
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

/* The new-chat screen, after Claude Duet: a serif question over the "Where" card, in the column the composer uses. */
.new-thread-empty {
  @apply flex-1 min-h-0 flex flex-col justify-center;
  align-items: stretch;
  gap: 22px;
  width: 100%;
  max-width: calc(var(--chat-column-width) + 2.5rem);
  margin: 0 auto;
  padding: 0 1.25rem 6vh;
}

.new-thread-heading {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 2.375rem;
  font-weight: 500;
  line-height: 1.12;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

/* Phones, after Claude Duet: the page uses the warm palette and the chat scrolls under a floating header. */
@media (max-width: 767px) {
  .content-root {
    background: var(--content-bg);
  }

  .content-root.has-floating-header {
    position: relative;
    --phone-header-space: calc(max(8px, env(safe-area-inset-top, 0px)) + 60px);
  }

  .content-root.has-floating-header .content-body {
    padding-top: 0;
  }

  .content-root.has-floating-header .content-thread :deep(.conversation-list) {
    padding-top: var(--phone-header-space);
    scroll-padding-top: var(--phone-header-space);
  }

  .content-root.has-floating-header .content-thread :deep(.conversation-history-control) {
    top: var(--phone-header-space);
  }

  .content-root.has-floating-header .content-thread :deep(.conversation-loading),
  .content-root.has-floating-header .content-thread :deep(.conversation-empty) {
    padding-top: calc(var(--phone-header-space) + 1.5rem);
  }

  .new-thread-empty {
    gap: 20px;
    padding: 0 16px 8vh;
  }

  .new-thread-heading {
    font-size: 30px;
    line-height: 1.15;
  }

}

/*
 * The chat's own header tools: round icon buttons on wide screens; on phones, one floating pill
 * with "⋯" (board and summary) and the ✓.
 */
.content-header-tools {
  display: flex;
  align-items: center;
  gap: 2px;
}

.content-header-tools:empty {
  display: none;
}

.header-icon-button,
.content-header-tools :deep(.workspace-summary-trigger) {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: none;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-secondary);
  transition: background-color 160ms ease, color 160ms ease;
}

.header-icon-button:hover,
.header-icon-button[aria-expanded='true'],
.content-header-tools :deep(.workspace-summary-trigger:hover),
.content-header-tools :deep(.workspace-summary-trigger[aria-expanded='true']) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.header-icon-button :deep(svg),
.content-header-tools :deep(.workspace-summary-trigger svg) {
  width: 19px;
  height: 19px;
  stroke-width: 1.75;
}

.content-header-tools.is-phone {
  height: 40px;
  gap: 0;
  padding: 0 2px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  box-shadow: 0 0 0 1px var(--float-border), var(--shadow-float);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
}

.content-header-tools.is-phone :deep(.header-round-button),
.content-header-tools.is-phone :deep(.chat-done-button) {
  width: 36px;
  height: 40px;
  border: 0;
  border-radius: var(--radius-pill);
  background-color: transparent;
  box-shadow: none;
  color: var(--text-primary);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.content-header-tools.is-phone :deep(.chat-done-button.is-done) {
  padding: 4px 2px;
  background-color: var(--text-primary);
  color: var(--content-bg);
}

.content-header-tools.is-phone :deep(svg) {
  width: 21px;
  height: 21px;
  stroke-width: 1.75;
}

:global(.chat-board-menu) {
  gap: 2px !important;
  padding: 6px !important;
  border-radius: var(--radius-popover) !important;
  background: var(--surface-card) !important;
  color: var(--text-primary) !important;
  box-shadow: var(--shadow-popover) !important;
  --tw-ring-shadow: 0 0 #0000 !important;
}

:global(.chat-board-menu > p) {
  margin: 0;
  padding: 6px 10px 4px;
  font-size: 12px;
  color: var(--text-tertiary);
}

.chat-board-menu-item {
  display: flex;
  width: 100%;
  min-height: 36px;
  align-items: center;
  padding: 0 10px;
  border-radius: 10px;
  color: var(--text-primary);
  font-size: 14px;
  text-align: left;
}

.chat-board-menu-item:hover {
  background: var(--surface-hover);
}

.phone-sheet-label {
  margin: 12px 4px 8px;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-tertiary);
}

.phone-sheet-label:first-child {
  margin-top: 0;
}

.phone-sheet-row-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.phone-sheet-row-note {
  font-size: 13px;
  color: var(--text-tertiary);
}

.phone-sheet-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.phone-sheet-row {
  display: flex;
  min-height: 56px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 16px;
  text-align: left;
}

.phone-sheet-row:active {
  background: var(--surface-hover);
}

.phone-sheet-row-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.new-thread-project-status,
.new-thread-project-error { @apply m-0 max-w-full text-sm; }
.new-thread-project-status,
.new-thread-project-path { color: var(--text-secondary); }
.new-thread-project-error { @apply flex w-full flex-col items-start gap-2; color: var(--status-danger); }
.new-thread-project-error p { @apply m-0 max-w-full; }
.new-thread-project-path { @apply break-all text-xs; }
.new-thread-project-error button { min-height: 44px; }

.build-badge {
  @apply hidden;
}

</style>
