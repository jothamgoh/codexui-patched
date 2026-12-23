<template>
  <DesktopLayout
    :class="{ 'has-task-sheet': taskSheet }"
    :is-sidebar-collapsed="isSidebarCollapsed"
    :mobile-sidebar-page="isChatsRoute"
    :aside-open="showTasksPanel"
    :list-open="showTasksColumn"
    @close-sidebar="setSidebarCollapsed(true)"
  >
    <!-- Wide screens: Duet's Tasks panel beside a chat, the same list as the Tasks page. -->
    <template #aside>
      <TasksScreen mode="panel" :now="clockNow" :chat-title="chatTitleFor" @close="setTasksPanelOpen(false)" />
    </template>
    <!-- Wide screens: the Tasks page's list, beside the task it opens. -->
    <template #list>
      <TasksScreen mode="column" :now="clockNow" :chat-title="chatTitleFor" :selected-todo-id="routeTodoId" />
    </template>
    <template #drawer>
      <section class="channels-drawer" aria-label="Channels">
        <p class="channels-drawer-title">Channels</p>
        <ChannelList
          :channels="channelList"
          :selected-id="currentChannel.id"
          :dots="channelDots"
          :activity="channelActivityById"
          @select="openChannel"
          @edit="editChannel"
          @create="createChannelSheet"
        />
      </section>
    </template>
    <template #sidebar>
      <section class="sidebar-root" :class="{ 'is-phone-page': isMobile, 'is-desk': !isMobile }">
        <!-- Phones: the Chats tab's page. -->
        <template v-if="isMobile">
          <div v-if="macHealth.problems.value.length > 0" class="sidebar-health">
            <MacHealthBanner v-for="problem in macHealth.problems.value" :key="problem.provider" :problem="problem" @open="showAccounts" />
          </div>

          <nav class="sidebar-primary-nav" aria-label="Primary">
            <button class="sidebar-primary-link is-new-chat-card" type="button" @click="onStartNewThreadFromToolbar">
              <Plus class="sidebar-primary-link-icon" aria-hidden="true" />
              <span>New chat</span>
            </button>
          </nav>

          <SidebarThreadTree v-bind="threadTreeProps" v-on="threadTreeEvents" />

          <MacStatus v-bind="macStatusProps" class="sidebar-mac" @open="showAccounts" @check-again="void macHealth.checkAgain()" />

          <div class="sidebar-bottom-stack">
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
                  <span>MCP servers</span>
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

              </div>
            </section>

            <UnifiedProviderStatus v-bind="providerStatusProps" class="sidebar-rate-limits" @providers-changed="onProvidersChanged" />
          </div>
        </template>

        <!-- Wide screens: Duet's sidebar. -->
        <DesktopSidebar
          v-else
          :everything="everythingChannel"
          :everything-active="routeChannelId === EVERYTHING_CHANNEL_ID"
          :everything-activity="channelActivityById[EVERYTHING_CHANNEL_ID]"
          :everything-dot="channelDotFor(EVERYTHING_CHANNEL_ID)"
          :tasks-active="isTasksRoute || isTaskRoute"
          :tasks-need-you="tasksNeedYou"
          :sessions-expanded="sessionsExpanded"
          :active-menu="activeSidebarMenu"
          :search-shortcut="chatSearchShortcutLabel"
          @toggle-sidebar="setSidebarCollapsed(true)"
          @open-everything="openChannel(EVERYTHING_CHANNEL_ID, { fromSidebar: true })"
          @open-tasks="openTasks"
          @create-channel="createChannelSheet"
          @new-chat="onStartNewThreadFromToolbar"
          @toggle-sessions="setSessionsExpanded(!sessionsExpanded)"
          @open-settings="openSettings()"
          @menu="onSidebarMenu"
        >
          <template #health>
            <div v-if="macHealth.problems.value.length > 0" class="sidebar-health">
              <MacHealthBanner v-for="problem in macHealth.problems.value" :key="problem.provider" :problem="problem" @open="showAccounts" />
            </div>
          </template>
          <template #channels="{ query }">
            <ChannelList
              variant="sidebar"
              :channels="channelList"
              :selected-id="routeChannelId"
              :dots="channelDots"
              :activity="channelActivityById"
              :query="query"
              @select="openChannel($event, { fromSidebar: true })"
              @edit="editChannel"
              @create="createChannelSheet"
            />
          </template>
          <template #sessions>
            <SidebarThreadTree v-bind="threadTreeProps" :compact="!sessionsExpanded" v-on="threadTreeEvents" />
          </template>
          <template #more>
            <MacStatus v-bind="macStatusProps" class="sidebar-mac" @open="showAccounts" @check-again="void macHealth.checkAgain()" />
            <UnifiedProviderStatus v-bind="providerStatusProps" class="sidebar-rate-limits" @providers-changed="onProvidersChanged" />
          </template>
          <template #footer>
            <VoiceCommandMic ref="chatsMicRef" v-model:status="chatsMicStatus" class="sidebar-voice-mic" size="compact" @result="onChatsVoiceResult" />
          </template>
        </DesktopSidebar>
      </section>
    </template>

    <template #content>
      <section
        ref="contentRootRef"
        class="content-root"
        :class="{
          'has-workspace-review': workspaceReviewOpen,
          'has-floating-header': phoneHeaderOverlay,
          'has-tab-bar': phoneTab !== null,
          'is-task-sheet': taskSheet,
        }"
      >
        <ContentHeader
          :title="contentTitle"
          :overlay="phoneHeaderOverlay"
          :hide-title="isNewChatRoute || (!isMobile && isTasksRoute)"
          :title-clickable="isChatRoute || isChannelRoute || isTaskRoute"
          :title-hint="isChannelRoute ? 'Channels' : isTaskRoute ? 'Task details' : 'Chat details'"
          @title-click="onTitleClick"
        >
          <template #leading>
            <template v-if="isMobile">
              <HeaderRoundButton v-if="phoneHeaderBackThreadId" class="phone-header-back" aria-label="Back to the parent chat" title="Back to the parent chat" @click="onSelectThread(phoneHeaderBackThreadId)">
                <ArrowLeft :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
              <HeaderRoundButton v-else-if="phoneTab === 'chat' || phoneTab === 'tasks'" class="phone-header-menu" aria-label="Channels" title="Channels" @click="openChannelPicker">
                <Menu :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
              <HeaderRoundButton v-else-if="phoneTab === 'chats'" class="phone-header-search" :aria-label="`Search chats`" title="Search chats" @click="openChatSearch">
                <Search :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
              <HeaderRoundButton v-else class="phone-header-back" aria-label="Back" title="Back" @click="taskSheet ? void taskSheetDrag.dismiss() : void goBack()">
                <ArrowLeft :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
            </template>
            <template v-else>
              <SidebarThreadControls
                v-if="isSidebarCollapsed"
                class="sidebar-thread-controls-header-host"
                :is-sidebar-collapsed="isSidebarCollapsed"
                :show-new-thread-button="true"
                @toggle-sidebar="setSidebarCollapsed(!isSidebarCollapsed)"
                @start-new-thread="onStartNewThreadFromToolbar"
              />
              <!-- A task opens beside the Tasks list: ✕ closes it, and the list stays. Narrow, it fills the page: ← goes back to the list. -->
              <button v-if="isTaskRoute && narrowDesk" type="button" class="desktop-back" aria-label="Back to Tasks" title="Back to Tasks" data-task-back @click="void closeDesktopTask()">
                <ArrowLeft aria-hidden="true" />
              </button>
              <button v-else-if="isTaskRoute" type="button" class="desktop-back" aria-label="Close the task" title="Close" @click="void closeDesktopTask()">
                <X aria-hidden="true" />
              </button>
            </template>
          </template>
          <template v-if="isChannelRoute && routeChannel" #title>
            <span class="channel-title">
              <ChannelIcon :icon="routeChannel.icon" :color="routeChannel.color" size="small" />
              <span class="channel-title-name">{{ routeChannel.name }}</span>
              <ChevronDown v-if="isMobile" class="channel-title-chevron" aria-hidden="true" />
            </span>
          </template>
          <template v-if="isTaskRoute && taskHeaderState" #meta>
            <span class="task-header-state">
              <span :class="`is-${taskHeaderState?.tone}`">{{ taskHeaderState?.label }}</span><template v-if="taskHeaderDetail">{{ taskHeaderState?.label ? ' · ' : '' }}{{ taskHeaderDetail }}</template>
            </span>
          </template>
          <template v-else-if="Boolean(selectedThreadProjectLabel || chatStatus)" #meta>
            <ChatHeaderSubtitle :folder="selectedThreadProjectLabel" :status="chatStatus" :title="selectedThread?.cwd || undefined" />
          </template>
          <template #actions>
            <div v-if="isTaskRoute && routeTodo" class="content-header-tools" :class="{ 'is-phone': isMobile }">
              <HeaderRoundButton class="phone-header-more" title="More for this task" aria-label="More for this task" @click="taskMenuOpen = true">
                <Ellipsis :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
              <TaskDoneButton :done="Boolean(routeTodo.completedAtIso)" :ready="!isMobile && checklistReady(routeTodo)" @click="void toggleRouteTaskDone()" />
            </div>
            <div v-else class="content-header-tools" :class="{ 'is-phone': isMobile }">
            <!-- Phones reach a chat's actions, its changes and its summary from a "⋯" sheet, to leave the title room. -->
            <template v-if="isMobile && isChatRoute && chatMoreActions.length > 0">
              <HeaderRoundButton class="phone-header-more" title="More for this chat" aria-label="More for this chat" @click="chatMoreSheetOpen = true">
                <Ellipsis :stroke-width="1.75" aria-hidden="true" />
              </HeaderRoundButton>
              <MoreSheet
                v-model:open="chatMoreSheetOpen"
                title="This chat"
                :heading="chatMoreHeading"
                :actions="chatMoreActions"
                rename-label="Chat name"
                :rename-value="selectedThread?.title ?? ''"
                @select="onChatMoreAction"
                @rename="renameSelectedChat"
              />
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
            <TaskDoneButton
              v-if="isChatRoute && chatTask"
              :done="Boolean(chatTask.completedAtIso)"
              :error="taskActionError?.todoId === chatTask.id ? taskActionError.message : ''"
              @click="void toggleChatTaskDone()"
            />
            </div>
            <VoiceCommandMic v-if="isMobile && isChatsRoute" ref="chatsMicRef" v-model:status="chatsMicStatus" class="phone-header-mic" @result="onChatsVoiceResult" />
            <button
              v-if="tasksPanelFits && !tasksPanelOpen"
              type="button"
              class="desktop-tasks-toggle"
              aria-label="Show Tasks beside the chat"
              title="Tasks"
              :aria-expanded="false"
              @click="setTasksPanelOpen(true)"
            >
              <ListChecks aria-hidden="true" />
            </button>
            <!-- Wide screens keep the account at the sidebar's foot; with the sidebar hidden, it comes back here. -->
            <AccountButton v-if="isMobile ? !isTaskRoute : isSidebarCollapsed" @click="openSettings()" />
          </template>
        </ContentHeader>

        <section class="content-body">
          <template v-if="isSkillsRoute">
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
                @new-chat="(code) => router.replace({ name: 'new-chat', query: { voice: code } })"
                @open-activity="(link) => router.replace({ name: 'home', query: voiceActivityQuery(link.focus, link.code) })"
                @navigate="onNavigateVoiceResult"
                @open-home="router.push({ name: 'home' })"
              />
            </div>
          </template>
          <template v-else-if="isNewChatRoute">
            <div class="content-grid">
              <div class="new-thread-empty">
                <h2 class="new-thread-heading">What should we work on?</h2>
                <NewThreadFolderPicker ref="newThreadFolderPickerRef" :model-value="newThreadCwd"
                  :options="newThreadFolderOptions" placeholder="Choose folder"
                  :default-add-value="defaultNewProjectName" :home-directory="homeDirectory"
                  :disabled="projectRegistrationBusy" @update:model-value="onSelectNewThreadFolder"
                  @add="onAddNewProject" />
                <p v-if="projectRegistrationBusy" class="new-thread-project-status" role="status">Opening the folder…</p>
                <div v-else-if="projectRegistrationError" class="new-thread-project-error" role="alert">
                  <p>{{ projectRegistrationError }}</p>
                  <p v-if="projectRegistrationRequest" class="new-thread-project-path">{{ projectRegistrationRequest.path }}</p>
                  <Button v-if="projectRegistrationRequest" variant="outline" type="button" @click="onAddNewProject('', true)">Try opening the folder again</Button>
                </div>
              </div>

              <div v-if="isMobile" ref="pipPlaceInNewChat" class="chat-pip-place" />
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
          <template v-else-if="isTasksRoute">
            <!-- Wide screens list the tasks beside this pane, which stays empty until one is picked, as in Duet; a narrow desktop shows the list alone. -->
            <TasksScreen v-if="tasksListFills" :mode="isMobile ? 'page' : 'column'" :now="clockNow" :chat-title="chatTitleFor" />
          </template>
          <template v-else-if="deskTaskPane">
            <TaskDeskPane
              ref="taskDeskRef"
              :todo="routeTodo"
              :missing="todosLoaded && !routeTodo"
              :now="clockNow"
              :threads="notificationThreads"
              :home-directory="homeDirectory"
              @save="void saveRouteTask($event)"
              @open-thread="onSelectThread"
              @copy-path="void copyText($event)"
              @toggle-done="void toggleRouteTaskDone()"
            />
          </template>
          <template v-else-if="isChatsRoute">
            <!-- Phones: DesktopLayout shows the chats (the sidebar) here, as a page of its own. -->
          </template>
          <template v-else-if="isChannelRoute && routeChannel && channelChatProblem">
            <ChannelChatStatus
              :channel="routeChannel"
              :state="channelChatProblem"
              :wide="!isMobile"
              @retry="retryChannelChat"
              @open-chats="isMobile ? openChats() : onStartNewThreadFromToolbar()"
              @open-accounts="showAccounts"
            />
          </template>
          <template v-else>
            <div class="content-grid">
              <section v-if="selectedHelperParentId" class="helper-chat-context" aria-label="Helper chat">
                <div class="helper-chat-links">
                  <span>Managed by the parent chat</span>
                  <button type="button" @click="onSelectThread(selectedHelperParentId)">Open parent chat</button>
                </div>
                <p>Use the parent chat to redirect or stop this work.</p>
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
                  :pin-requests-to="isTaskRoute && taskThreadId ? '#task-pinned-requests' : ''"
                  :brief-above="isTaskRoute"
                  :look="calmChat ? 'conversation' : 'session'"
                  @update-scroll-state="onUpdateThreadScrollState"
                  @load-earlier="loadEarlierMessages()"
                  @respond-server-request="onRespondServerRequest"
                  @add-response-annotation="onAddResponseAnnotation"
                  @fork="onForkThread"
                  @rollback="onRollback"
                >
                  <template v-if="isTaskRoute && routeTodo" #before="{ brief }">
                    <p v-if="shownTaskError" class="task-action-error is-page" role="alert">{{ shownTaskError }}</p>
                    <TaskDetails
                      ref="taskDetailsRef"
                      :todo="routeTodo"
                      :now="clockNow"
                      :threads="notificationThreads"
                      :home-directory="homeDirectory"
                      :asked="brief?.text ?? ''"
                      @save="void saveRouteTask($event)"
                      @open-thread="onSelectThread"
                      @copy-path="void copyText($event)"
                    />
                    <ChannelHistoryLine v-if="taskEarlierChat" earlier earlier-label="Earlier chat" @earlier="openEarlierChat(taskEarlierChat)" />
                  </template>
                  <template v-else-if="channelHistoryLine || channelCoverLine" #before>
                    <ChannelCoverLine v-if="channelCoverLine" :text="channelCoverLine" />
                    <ChannelHistoryLine
                      v-if="channelHistoryLine"
                      :note="channelHistoryLine.note"
                      :earlier="Boolean(channelHistoryLine.earlier)"
                      :latest="channelHistoryLine.latest"
                      :earlier-label="channelHistoryLine.earlierLabel"
                      :latest-label="channelHistoryLine.latestLabel"
                      @earlier="openEarlierChat(channelHistoryLine.earlier)"
                      @latest="openChannelOfEarlierChat"
                    />
                  </template>
                  <template v-if="(isTaskRoute && routeTodo) || (isChannelRoute && routeChannel)" #empty>
                    <p v-if="isTaskRoute" class="task-chat-empty">Nothing in this task’s chat yet.</p>
                    <div v-else-if="routeChannel" class="channel-intro">
                      <ChannelIcon :icon="routeChannel.icon" :color="routeChannel.color" size="large" tile />
                      <p class="channel-intro-title">{{ routeChannel.name }}</p>
                      <p class="channel-intro-text">{{ routeChannel.purpose || (routeChannel.id === EVERYTHING_CHANNEL_ID ? 'Your main channel. Ask anything; Claude suggests tasks and follows them here.' : 'Ask anything about this channel.') }}</p>
                    </div>
                  </template>
                </ThreadConversation>
              </div>

              <div class="composer-with-queue">
                <!-- Phones: the floating ask card docks here (ChatPip.vue), off the feed's text. -->
                <div v-if="isMobile" ref="pipPlaceInChat" class="chat-pip-place" />
                <TaskOpenQuestion v-if="isTaskRoute && taskThreadId" :thread-id="taskThreadId" />
                <!-- Its chat's approvals and questions, pinned here by the conversation (pinRequestsTo). -->
                <div v-if="isTaskRoute && taskThreadId" id="task-pinned-requests" />
                <LimitContinuation
                  v-if="!isNewChatRoute && selectedThreadNeedsLimitContinuation"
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
                <QuietLine v-if="earlierChannel" class="earlier-chat-note" :text="`What you send here goes to ${earlierChannel.name}, in its current chat.`" />
                <QuietLine v-else-if="earlierTask" class="earlier-chat-note" :text="`What you send here goes to “${earlierTask.text}”, in its current chat.`" />
                <ThreadComposer ref="threadComposerRef" :active-thread-id="composerThreadContextId"
                  :phone="isMobile"
                  :cwd="composerCwd"
                  :models="composerModelIds"
                  :model-options="availableModels"
                  :provider="composerProvider"
                  :selected-model="selectedModelId" :selected-reasoning-effort="selectedReasoningEffort"
                  :skills="installedSkills"
                  :threads="composerThreadMentions"
                  :thread-token-usage="composerThreadTokenUsage"
                  :cost-usd="composerCostUsd"
                  :reply-model="composerReplyModel"
                  :show-context-usage="true"
                  :goal="selectedThreadGoal"
                  :turn-activity-label="composerTurnActivityLabel"
                  :is-turn-in-progress="isSelectedThreadInProgress" :is-interrupting-turn="isInterruptingTurn"
                  :placeholder="isTaskRoute || earlierTask ? 'Add a reply' : isChannelRoute && routeChannel ? `Message ${routeChannel.name}` : earlierChannel ? `Message ${earlierChannel.name}` : undefined"
                  :calm="calmChat"
                  new-chat-available
                  @new-chat="onStartNewThreadFromToolbar"
                  @submit="onSubmitThreadMessage" @update:selected-model="onSelectModel"
                  @update:selected-reasoning-effort="onSelectReasoningEffort" @interrupt="onInterruptTurn"
                  @set-goal="onSetGoal" @clear-goal="onClearGoal" @update-goal-status="onUpdateGoalStatus" />
              </div>
            </div>
          </template>
        </section>
        <PhoneTabBar v-if="phoneTab" :active="phoneTab" :dots="tabDots" @select="onSelectTab" />
      </section>
    </template>
  </DesktopLayout>
  <!-- Phones: what a started task's sheet covers, the screen it was opened from, receded behind it. -->
  <Teleport to="body">
    <div v-if="taskSheet" class="task-presenting" aria-hidden="true" inert>
      <div ref="presentingScreenRef" class="task-presenting-screen" />
      <div class="task-presenting-dim" :style="presentingDimStyle" />
    </div>
  </Teleport>
  <TaskPageHost
    :threads="notificationThreads"
    :now="clockNow"
    :folders="newThreadFolderOptions"
    :default-cwd="newThreadCwd"
    :home-directory="homeDirectory"
    @open-thread="onSelectThread"
    @failed="(todoId, message) => { taskActionError = { todoId, message } }"
  />
  <InboxCardSheet :threads="notificationThreads" @open-chat="onSelectThread" />
  <ChatPip :pip="shownPip" @open="openPip" @dismiss="chatPip.dismiss" />
  <SettingsSheet @open-accounts="openAccountsFromSettings" @providers-changed="onProvidersChanged">
    <template #general>
      <AppearanceSetting :model-value="themePreference" @update:model-value="setThemePreference" />
      <UiFontSizeControl :model-value="uiFontSize" @update:model-value="setUiFontSize" />
      <SpeedSettingControl
        v-if="fastModeAvailable"
        :model-value="fastModeEnabled"
        :is-saving="isUpdatingFastMode"
        :error="fastModeError"
        @update:model-value="setFastModeEnabled"
      />
      <QuestionSettingControl />
      <ChatOffersSettingControl />
    </template>
  </SettingsSheet>
  <ChannelSheet
    :open="channelSheet.open"
    :channel="channelSheet.channel"
    :folders="newThreadFolderOptions"
    :default-cwd="channelById(EVERYTHING_CHANNEL_ID)?.cwd || newThreadCwd"
    :home-directory="homeDirectory"
    @close="channelSheet = { open: false, channel: null }"
    @saved="onChannelSaved"
    @deleted="onChannelDeleted"
  />
  <BottomSheet v-model:open="channelPickerOpen" title="Channels">
    <ChannelList
      variant="sheet"
      :channels="channelList"
      :selected-id="currentChannel.id"
      :dots="channelDots"
      :activity="channelActivityById"
      @select="openChannel"
      @edit="editChannel"
      @create="createChannelSheet"
    />
  </BottomSheet>
  <TaskMenu
    v-model:open="taskMenuOpen"
    :todo="routeTodo"
    :now="clockNow"
    :extra="routeTaskMenuRows"
    :error="shownTaskError"
    @select="onTaskMenuAction"
    @failed="(todoId, message) => { taskActionError = { todoId, message } }"
  />
  <ChatSearchDialog
    :open="isChatSearchOpen"
    :threads="notificationThreads"
    :pinned-thread-ids="pinnedThreadIds"
    :project-display-name-by-id="projectDisplayNameById"
    @close="closeChatSearch"
    @select="onSelectSearchThread"
  />
  <div class="build-badge" aria-label="Worktree name">
    WT {{ worktreeName }}
  </div>
</template>

<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue'
import { Archive, ArrowLeft, Blocks, ChevronDown, Ellipsis, FileDiff, GitFork, ListChecks, ListTree, Menu, Pencil, Pin, PinOff, Plus, Search, Square, TextAlignStart, Trash2, X } from '@lucide/vue'
import { useRoute, useRouter } from 'vue-router'
import DesktopLayout from './components/layout/DesktopLayout.vue'
import SidebarThreadTree from './components/sidebar/SidebarThreadTree.vue'
import ContentHeader from './components/content/ContentHeader.vue'
import TaskDoneButton from './components/content/chrome/TaskDoneButton.vue'
import ChatHeaderSubtitle from './components/content/chrome/ChatHeaderSubtitle.vue'
import UsageLimitBanner from './components/content/chrome/UsageLimitBanner.vue'
import HeaderRoundButton from './components/content/chrome/HeaderRoundButton.vue'
import PhoneTabBar from './components/content/chrome/PhoneTabBar.vue'
import ChannelChatStatus from './components/content/channels/ChannelChatStatus.vue'
import ChannelIcon from './components/content/channels/ChannelIcon.vue'
import ChannelList from './components/content/channels/ChannelList.vue'
import ChannelSheet from './components/content/channels/ChannelSheet.vue'
import InboxCardSheet from './components/content/inbox/InboxCardSheet.vue'
import TaskDetails from './components/content/tasks/TaskDetails.vue'
import type { TaskEdit } from './components/content/tasks/TaskBrief.vue'
import TaskOpenQuestion from './components/content/tasks/TaskOpenQuestion.vue'
import { pipPlace } from './components/content/inbox/pipPlace'
import TaskMenu from './components/content/tasks/TaskMenu.vue'
import TaskPageHost from './components/content/tasks/TaskPageHost.vue'
import TaskDeskPane from './components/content/tasks/TaskDeskPane.vue'
import TasksScreen from './components/content/tasks/TasksScreen.vue'
import { copyText } from './components/content/chat/clipboard'
import { useChannels } from './composables/useChannels'
import { provideHomeDirectory } from './composables/useHomeDirectory'
import { useTaskPage } from './composables/useTaskPage'
import { provideTaskStates } from './composables/useTaskStates'
import { useTodos } from './composables/useTodos'
import { useTaskSeen } from './composables/useTaskSeen'
import { EVERYTHING_CHANNEL_ID, type Channel } from './types/channels'
import { activityLinkLanding, backAction, chatRoute, phoneTabFor, taskLandingForChat, TASKS_SPLIT_MIN_WIDTH, tasksColumnShows, tasksListFillsPage, tasksPanelFits as tasksPanelFitsOn, taskRoute, type PhoneTab } from './utils/appRoutes'
import { headName, type TaskMessageSender } from './utils/taskMessages'
import { chatBefore, channelChatIds } from './utils/channelChats'
import { activeCover, coverLine } from './utils/channelCover'
import { buildTasks, channelDots as channelDotsFor, EVERYTHING_SCOPE, restingRepeatLine, taskDoneByLabel, tasksDot, tasksNeedingYou, type ChannelDot } from './utils/tasksView'
import { TASK_STATE_TONES } from './utils/taskStates'
import { useSchedules } from './composables/useSchedules'
import { useInboxCards } from './composables/useInboxCards'
import { useRelativeTimeClock } from './composables/useRelativeTimeClock'
import { chatStatusReader, shownInboxCards } from './utils/notificationActivity'
import { refreshProviderHealth, useProviderHealth } from './composables/useProviderHealth'
import MacHealthBanner from './components/sidebar/MacHealthBanner.vue'
import MacStatus from './components/sidebar/MacStatus.vue'
import { channelActivity, chatTabDot } from './utils/channelActivity'
import { chatsTabDot } from './utils/chatsView'
import BottomSheet from './components/ui/sheet/BottomSheet.vue'
import MoreSheet, { type MoreAction } from './components/content/chrome/MoreSheet.vue'
import { useChatDetailsSheet } from './composables/useChatDetailsSheet'
import { chatHeaderStatus, isCalmChat } from './utils/phoneChrome'
import { deleteRefusal, stopThenDelete, type DeleteRefusal } from './utils/chatDelete'
import { checklistReady } from './utils/taskPane'
import { primaryModifierKey, SHORTCUT_PLATFORM, shortcutLabel } from './utils/shortcutKeys'
import { chatBeforeInTask, taskChatIds, taskOfChat, taskOfEarlierChat } from './utils/inboxTasks'
import ThreadConversation from './components/content/ThreadConversation.vue'
import ChannelHistoryLine from './components/content/chat/ChannelHistoryLine.vue'
import ChannelCoverLine from './components/content/chat/ChannelCoverLine.vue'
import QuietLine from './components/content/chat/QuietLine.vue'
import ThreadComposer from './components/content/ThreadComposer.vue'
import { useComposerDraftStore } from './stores/composerDrafts'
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
import { activityLinkFromQuery, EXPIRED_VOICE_NOTE, planChatsVoiceLanding, voiceActivityNote, voiceActivityQuery, type ActivityLink, type ChatsLanding, type VoiceActivityNote } from './utils/voiceLanding'
import { IDLE_MIC_STATUS, type VoiceMicStatus } from './utils/voiceMic'
import type { VoiceCommandResponse } from './api/voice'
import { useChatActivityFeed } from './composables/useChatActivityFeed'
import { useWebPushNotifications } from './composables/useWebPushNotifications'
import Button from './components/ui/button/Button.vue'
import ChatSearchDialog from './components/content/ChatSearchDialog.vue'
import UnifiedProviderStatus from './components/content/UnifiedProviderStatus.vue'
import { providerForModelId, providerForThreadId, type ChatProvider } from './utils/chatProvider'
import AppearanceSetting from './components/content/AppearanceSetting.vue'
import UiFontSizeControl from './components/content/UiFontSizeControl.vue'
import SpeedSettingControl from './components/content/SpeedSettingControl.vue'
import VoiceCommandMic from './components/content/VoiceCommandMic.vue'
import ChatPip from './components/content/inbox/ChatPip.vue'
import { useChatPip } from './components/content/inbox/useChatPip'
import AccountButton from './components/content/settings/AccountButton.vue'
import SettingsSheet from './components/content/settings/SettingsSheet.vue'
import { openSettings, useSettingsSheet } from './composables/useSettingsSheet'
import QuestionSettingControl from './components/content/QuestionSettingControl.vue'
import ChatOffersSettingControl from './components/content/ChatOffersSettingControl.vue'
import WorkspaceSummaryButton from './components/content/WorkspaceSummaryButton.vue'
import SidebarThreadControls from './components/sidebar/SidebarThreadControls.vue'
import DesktopSidebar from './components/sidebar/DesktopSidebar.vue'
import IconTablerChevronDown from './components/icons/IconTablerChevronDown.vue'
import IconTablerPlug from './components/icons/IconTablerPlug.vue'
import IconTablerPuzzle from './components/icons/IconTablerPuzzle.vue'
import IconTablerSearch from './components/icons/IconTablerSearch.vue'
import { useDesktopState } from './composables/useDesktopState'
import { useMobile } from './composables/useMobile'
import { useSheetDrag } from './composables/useSheetDrag'
import { recedeScreen } from './utils/presentingScreen'
import { showSnapshot, snapshotScreen, type ScreenSnapshot } from './utils/screenSnapshot'
import { usePinnedThreads } from './composables/usePinnedThreads'
import { togglePinIntent } from './utils/pinnedThreads'
import { useTheme } from './composables/useTheme'
import { useUiFontSize } from './composables/useUiFontSize'
import {
  getHomeDirectory,
  getHostHome,
  getProjectRootSuggestion,
  openProjectRoot,
  getThreadSummary,
  type PluginMentionParam,
  type ThreadMentionParam,
} from './api/codexGateway'
import type { ReasoningEffort, ResponseTextAnnotation, ThreadScrollState, UiMessage, UiThread, UiProjectGroup } from './types/codex'

import { h, type AsyncComponentLoader } from 'vue'
import ScreenLoadState from './components/content/ScreenLoadState.vue'

function lazyScreen(loader: AsyncComponentLoader) {
  return defineAsyncComponent({ loader, loadingComponent: ScreenLoadState,
    errorComponent: () => h(ScreenLoadState, { failed: true }), delay: 200, timeout: 20_000 })
}
const SkillsHub = lazyScreen(() => import('./components/content/SkillsHub.vue'))
const McpHub = lazyScreen(() => import('./components/content/McpHub.vue'))
const PluginsHub = lazyScreen(() => import('./components/content/PluginsHub.vue'))

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'codex-web-local.sidebar-collapsed.v1'
const SIDEBAR_TOOLS_OPEN_STORAGE_KEY = 'codex-web-local.sidebar-tools-open.v1'
const SESSIONS_EXPANDED_STORAGE_KEY = 'codexui.sidebar.sessions-all.v1'
const TASKS_PANEL_STORAGE_KEY = 'codexui.tasks-panel.v1'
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
  selectedThreadCostUsd,
  selectedThreadReplyModel,
  selectedThreadScrollState,
  selectedThreadServerRequests,
  pendingServerRequests,
  selectedLiveOverlay,
  selectedThreadId,
  availableModelIds,
  availableModels,
  selectedModelId,
  selectedReasoningEffort,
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
  unarchiveThreadById,
  deleteThreadById,
  stopThreadById,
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
  limitContinuationThreadIds,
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
const composerDraftStore = useComposerDraftStore()
const pendingRequestThreadIds = computed(() => new Set(pendingServerRequests.value.map((request) => request.threadId).filter(Boolean)))
const inboxCards = useInboxCards()
const clockNow = useRelativeTimeClock()
/** Each chat's most pressing open decision card, which the Chats list puts under Needs you. */
const openDecisionByThreadId = computed(() => {
  const decisions: Record<string, { title: string; at: string }> = {}
  for (const card of shownInboxCards(inboxCards.items.value, clockNow.value, inboxCards.answeringIds.value)) {
    if (card.kind === 'decision' && card.threadId && !decisions[card.threadId]) decisions[card.threadId] = { title: card.title, at: card.createdAtIso }
  }
  return decisions
})
/**
 * Chats that finished their reply and wait on a decision Jo has not made yet: the chat's header
 * says they need him. A chat still replying says it is working.
 */
const decisionCardThreadIds = computed(() => {
  const replying = new Set(notificationThreads.value.flatMap((thread) => thread.inProgress ? [thread.id] : []))
  return Object.keys(openDecisionByThreadId.value).filter((threadId) => !replying.has(threadId))
})
/** Channels' chats, on duty or earlier, by the channel's name. */
const channelNameByThreadId = computed(() => Object.fromEntries(channelList.value.flatMap((channel) => channelChatIds(channel).map((threadId) => [threadId, channel.name]))))
/** Started tasks' chats; a chat that took a task on itself (runHere) stays one of Jo's chats. */
const taskChatThreadIdSet = computed(() => taskChatIds(todosForTasks.value))
const taskChatThreadIds = computed(() => [...taskChatThreadIdSet.value])
// A chat blocked on the user's answer is not working.
// A channel's chat lives under Channels, not among the chats; a deleted channel's chat comes back here.
const channelThreadIds = computed(() => new Set(Object.keys(channelNameByThreadId.value)))
/**
 * One of Duet's conversations, a channel's chat or a task's own chat: its feed draws each reply in a
 * card (the conversation look) and its composer is the calm one, without the model and effort chips.
 * Every other chat keeps the session look and its chips.
 */
const calmChat = computed(() => isCalmChat(composerThreadContextId.value, { channelThreadIds: channelThreadIds.value, taskThreadIds: taskChatThreadIdSet.value }))
const sidebarProjectGroups = computed<UiProjectGroup[]>(() => projectGroups.value.map((group) => ({
  ...group,
  threads: group.threads
    .filter((thread) => !channelThreadIds.value.has(thread.id))
    .map((thread) => pendingRequestThreadIds.value.has(thread.id) ? { ...thread, inProgress: false } : thread),
})).filter((group) => group.threads.length > 0 || !projectGroups.value.find((entry) => entry.projectName === group.projectName)?.threads.length))
/** The chats list's props and events, the same on the phone's Chats page and in the desktop sidebar's Sessions. */
const threadTreeProps = computed(() => ({
  groups: sidebarProjectGroups.value,
  projectDisplayNameById: projectDisplayNameById.value,
  pinnedThreadIds: pinnedThreadIds.value,
  chatActivity: taskStates.chatActivity.value,
  decisions: openDecisionByThreadId.value,
  channelNames: channelNameByThreadId.value,
  taskThreadIds: taskChatThreadIds.value,
  selectedThreadId: selectedThreadId.value,
  isLoading: isLoadingThreads.value,
  showShortcutHints: isCommandKeyHeld.value,
  landing: chatsLanding.value,
  micStatus: chatsMicStatus.value,
  deleteChat,
  stopAndDeleteChat,
}))
const threadTreeEvents = {
  'retry-voice': () => chatsMicRef.value?.retry(),
  select: (threadId: string) => onSelectThread(threadId),
  'shortcut-threads-change': (threadIds: string[]) => onShortcutThreadsChange(threadIds),
  'set-thread-pinned': (intent: Parameters<typeof updatePinnedThread>[0]) => updatePinnedThread(intent),
  'set-pinned-threads-order': (threadIds: string[]) => reorderPinnedThreads(threadIds),
  archive: (threadId: string) => onArchiveThread(threadId),
  unarchive: (threadId: string) => onUnarchiveThread(threadId),
  'rename-thread': (payload: { threadId: string; name: string }) => onRenameThread(payload),
  'start-new-thread': (projectName: string) => void onStartNewThread(projectName),
  'rename-project': (payload: { projectName: string; displayName: string }) => onRenameProject(payload),
  'remove-project': (projectName: string) => onRemoveProject(projectName),
  'reorder-project': (payload: { projectName: string; toIndex: number }) => onReorderProject(payload),
  'reorder-thread': (payload: { threadId: string; toIndex: number; projectName?: string; threadIds?: string[] }) => onReorderThread(payload),
}
const macStatusProps = computed(() => ({
  hostName: hostName.value,
  problems: macHealth.problems.value,
  needsYou: chatsNeedYouIds.value.length,
  checkedAt: macHealth.checkedAt.value,
  checking: macHealth.checking.value,
}))
const providerStatusProps = computed(() => ({
  rateLimits: accountRateLimits.value,
  refreshRateLimits: refreshAccountRateLimits,
  useRateLimitReset,
  isUsingRateLimitReset: isUsingRateLimitReset.value,
}))
const chatMoreSheetOpen = ref(false)
const isRouteSyncInProgress = ref(false)
const hasInitialized = ref(false)
const newThreadCwd = ref(loadNewThreadCwd())
const projectRegistrationBusy = ref(false)
const projectRegistrationError = ref('')
const projectRegistrationRequest = ref<{ path: string; createIfMissing: boolean; label: string } | null>(null)
const isSidebarCollapsed = ref(loadSidebarCollapsed())
const isSidebarToolsOpen = ref(loadSidebarToolsOpen())
/** The desktop sidebar's Show all: every chat in its sections, This Mac, and Accounts and usage. */
const sessionsExpanded = ref(loadFlag(SESSIONS_EXPANDED_STORAGE_KEY))
/** Wide screens: Tasks open beside the chats, as Jo last left it. */
const tasksPanelOpen = ref(loadFlag(TASKS_PANEL_STORAGE_KEY))
const isChatSearchOpen = ref(false)
const defaultNewProjectName = ref('New Project (1)')
const homeDirectory = ref('')
provideHomeDirectory(homeDirectory)
/** The computer's own name, for This Mac in Chats. */
const hostName = ref('')
const visibleThreadIdsForShortcuts = ref<string[]>([])
const hasVisibleThreadShortcutOrder = ref(false)
const isCommandKeyHeld = ref(false)
const threadComposerRef = ref<{
  toggleDictation: () => void
  addResponseAnnotation: (annotation: ResponseTextAnnotation) => void
  focusComposer: () => void
} | null>(null)
let lastAppResumeRefreshAt = 0
const chatSearchShortcutLabel = shortcutLabel('K', SHORTCUT_PLATFORM)
/** The key that, held, shows the chats' numbers: ⌘ on a Mac, Ctrl elsewhere (Omarchy keeps Super). */
const shortcutModifierKey = primaryModifierKey(SHORTCUT_PLATFORM)

const routeThreadId = computed(() => {
  const rawThreadId = route.params.threadId
  return typeof rawThreadId === 'string' ? rawThreadId : ''
})

// --- Tabs, channels and tasks -----------------------------------------------------

const {
  channels: channelList,
  current: currentChannel,
  chatStates: channelChatStates,
  setCurrent: setCurrentChannel,
  channelById,
  channelForThread,
  earlierChannelOf,
  openChat: openChannelChat,
  loaded: channelsLoaded,
} = useChannels()
const { todos: todosForTasks, loaded: todosLoaded, updateTodo: updateTodoItem, removeTodo: removeTodoItem } = useTodos()
const { openTask } = useTaskPage()
const isChannelRoute = computed(() => route.name === 'channel')
const isTasksRoute = computed(() => route.name === 'tasks')
const isChatsRoute = computed(() => route.name === 'chats')
const isTaskRoute = computed(() => route.name === 'task')
/** The phone tab on show; null on a full-screen page (a chat, a task, the new-chat screen, a hub). */
const phoneTab = computed<PhoneTab | null>(() => isMobile.value ? phoneTabFor(route.name) : null)
const routeChannelId = computed(() => isChannelRoute.value && typeof route.params.channelId === 'string' ? route.params.channelId : '')
const routeChannel = computed(() => routeChannelId.value ? channelById(routeChannelId.value) : null)
const routeChannelChat = computed(() => routeChannel.value ? channelChatStates.value[routeChannel.value.id] ?? null : null)
/** The chat the Chat tab shows: the channel's, once it is known. */
const channelThreadId = computed(() => {
  const state = routeChannelChat.value
  return state?.status === 'ready' ? state.threadId : routeChannel.value?.threadId ?? ''
})
/** Why the Chat tab shows no chat yet: it is being opened, or could not be. */
const channelChatProblem = computed(() => {
  const state = routeChannelChat.value
  if (!routeChannel.value || channelThreadId.value) return null
  return state && state.status !== 'ready' ? state : { status: 'opening' as const }
})
/** The channel the chat on show was on duty for earlier, when Jo opened one of its earlier chats to read. */
const earlierChannel = computed(() => (route.name === 'thread' ? earlierChannelOf(routeThreadId.value) : null))
/** The task the chat on show ran before the task moved to another model, when Jo opened it to read. */
const earlierTask = computed(() => (route.name === 'thread' && !earlierChannel.value ? taskOfEarlierChat(routeThreadId.value, todosForTasks.value) : null))
/** The chat a moved task ran in before this one, for the "Earlier chat" line below its brief. */
const taskEarlierChat = computed(() => {
  if (selectedThreadHasEarlierMessages.value || !routeTodo.value || !taskThreadId.value) return null
  return chatBeforeInTask(routeTodo.value, taskThreadId.value)
})

/**
 * The quiet line at the top of a channel's conversation once the channel has moved on to a new chat:
 * "Earlier in this channel" opens the chat before; an earlier chat also says whose it is, with the
 * way back. A moved task's earlier chat says the same of its task. Shown once the chat's top is
 * loaded, so it sits above its first message.
 */
const channelHistoryLine = computed(() => {
  if (selectedThreadHasEarlierMessages.value) return null
  const channelWords = { earlierLabel: 'Earlier in this channel', latestLabel: 'Back to the channel' }
  if (isChannelRoute.value && routeChannel.value) {
    const earlier = chatBefore(routeChannel.value, channelThreadId.value)
    return earlier ? { note: '', earlier, latest: false, ...channelWords } : null
  }
  const channel = earlierChannel.value
  if (channel) return { note: `An earlier chat of “${channel.name}”`, earlier: chatBefore(channel, routeThreadId.value), latest: true, ...channelWords }
  const task = earlierTask.value
  return task ? { note: `An earlier chat of “${task.text}”`, earlier: chatBeforeInTask(task, routeThreadId.value), latest: true, earlierLabel: 'Earlier chat', latestLabel: 'Back to the task' } : null
})

/**
 * While a backup covers for the channel's chat, which ran out of usage, one quiet line at the top
 * says who answers and when the channel's own model should be back; '' otherwise.
 */
const channelCoverLine = computed(() => {
  const channel = isChannelRoute.value ? routeChannel.value : null
  const cover = channel ? activeCover(channel) : null
  if (!cover || cover.coverThreadId !== channelThreadId.value) return ''
  return coverLine(cover, availableModels.value, clockNow.value)
})

/** Opens a channel's or a moved task's earlier chat, to read. */
function openEarlierChat(threadId: string | null | undefined): void {
  if (threadId) void router.push({ name: 'thread', params: { threadId }, query: { earlier: '1' } })
}

/** From an earlier chat, back to where its conversation carries on: the channel, or the task. */
function openChannelOfEarlierChat(): void {
  const channel = earlierChannel.value
  if (channel) void router.push({ name: 'channel', params: { channelId: channel.id } })
  else if (earlierTask.value) void router.push(taskRoute(earlierTask.value.id))
}

const routeTodoId = computed(() => isTaskRoute.value && typeof route.params.todoId === 'string' ? route.params.todoId : null)
const taskStates = provideTaskStates({
  threads: computed(() => notificationThreads.value),
  threadSources: computed(() => threadSourceById.value),
  pendingRequests: computed(() => pendingServerRequests.value),
  pinnedThreadIds: computed(() => pinnedThreadIds.value),
  readAtByThreadId: computed(() => readStateByThreadId.value),
  channelIdForThread: (threadId) => channelForThread(threadId)?.id ?? null,
  pausedThreadIds: limitContinuationThreadIds,
  openTask,
  openSender: openRelaySender,
})
/** The task the route shows; its details (TaskDetails) read the rest of its view themselves. */
const routeTodo = computed(() => routeTodoId.value ? todosForTasks.value.find((todo) => todo.id === routeTodoId.value) ?? null : null)
const taskSeen = useTaskSeen()
// A task open on its page has nothing new for Jo: its result and its return from Not yet count as seen.
watch(routeTodo, (todo) => { if (todo) taskSeen.markTaskSeen(todo, clockNow.value) }, { immediate: true })
// A task a chat works on here has no conversation of its own: it opens as its page (below).
const taskThreadId = computed(() => routeTodo.value?.runHere ? '' : routeTodo.value?.threadId ?? '')
/** The chat the route shows: a chat, a channel's chat, or a started task's chat. */
const routeTargetThreadId = computed(() => {
  if (route.name === 'thread') return routeThreadId.value
  if (route.name === 'channel') return channelThreadId.value
  if (route.name === 'task') return taskThreadId.value
  return ''
})
/** The phone's channels drawer (the ☰), and the desktop's channel picker. */
const channelPickerOpen = ref(false)
const channelSheet = ref<{ open: boolean; channel: Channel | null }>({ open: false, channel: null })
/** Phones: where the floating ask card docks, above the reply bar of the screen that shows. */
const pipPlaceInChat = ref<HTMLElement | null>(null)
const pipPlaceInNewChat = ref<HTMLElement | null>(null)
watchEffect(() => { pipPlace.value = pipPlaceInChat.value ?? pipPlaceInNewChat.value })
const taskMenuOpen = ref(false)
/** The started task's brief at the top of its conversation, whose note the ⋯ edits. */
const taskDetailsRef = ref<InstanceType<typeof TaskDetails> | null>(null)
/** Why marking a task done, saving or deleting it failed, shown on that task's page. */
const taskActionError = ref<{ todoId: string; message: string } | null>(null)
const shownTaskError = computed(() => taskActionError.value?.todoId === routeTodoId.value ? taskActionError.value.message : '')


// The Chat tab: the channel it shows becomes the current one, and its chat is opened (or made).
// Watched as separate values, so a new channel list with the same channel in it opens nothing:
// opening a chat answers with a new list, which would otherwise open it again, endlessly.
const routeChannelKnown = computed(() => routeChannel.value !== null)
watch([routeChannelId, channelsLoaded, routeChannelKnown], ([channelId, loaded]) => {
  if (!channelId) return
  if (!channelById(channelId)) {
    if (loaded) void router.replace({ name: 'channel', params: { channelId: EVERYTHING_CHANNEL_ID }, query: route.query })
    return
  }
  setCurrentChannel(channelId)
  void openChannelChat(channelId)
}, { immediate: true })

// Each task's page opens without another task's error.
watch(routeTodoId, (todoId) => {
  if (taskActionError.value?.todoId !== todoId) taskActionError.value = null
})

// A started task's conversation lives in its task: a link to its own chat (#/thread/<id>, from a
// feed, a reply, a push or search) opens the task, with the conversation on its page.
watch([() => route.name, routeThreadId, todosForTasks], ([name, threadId, todos]) => {
  const landing = name === 'thread' ? taskLandingForChat(threadId, todos) : null
  if (landing) void router.replace(landing)
}, { immediate: true })

// Phones: a task that has not started, is worked on in another chat (runHere), or is gone opens as
// its page over the channel instead. A wide screen shows it beside the Tasks list (TaskDeskPane).
watch([routeTodoId, todosLoaded, taskThreadId, isMobile], ([todoId, loaded, threadId, mobile]) => {
  if (!mobile || !todoId || !loaded || threadId) return
  void router.replace({ name: 'home', query: { todo: todoId } })
})

/** Below about 1,100 px a desktop shows the Tasks list alone, and a task full width with a back arrow. */
const narrowDesk = useMediaQuery(`(max-width: ${(TASKS_SPLIT_MIN_WIDTH - 1).toString()}px)`)
/** Wide screens: the Tasks page lists its tasks beside the one open. */
const showTasksColumn = computed(() => tasksColumnShows(route.name, isMobile.value, narrowDesk.value))
/** The Tasks page's list fills the content: a phone's Tasks tab, or a narrow desktop's Tasks page. */
const tasksListFills = computed(() => tasksListFillsPage(route.name, isMobile.value, narrowDesk.value))
/** Wide screens: a task with no conversation of its own shows its brief and its wide button beside the list. */
const deskTaskPane = computed(() => !isMobile.value && isTaskRoute.value && !taskThreadId.value)
const taskDeskRef = ref<InstanceType<typeof TaskDeskPane> | null>(null)

/** ✕ on a task beside the Tasks list: the task closes, and the list stays. */
function closeDesktopTask(): Promise<unknown> {
  return router.push({ name: 'tasks' })
}

/** Away from a task that is done or deleted: a phone goes back where it came from; a wide screen, to the Tasks list. */
function leaveTask(): Promise<unknown> {
  return isMobile.value ? goBack() : router.replace({ name: 'tasks' })
}

// Chats is a phone tab; a wide screen lists the chats in its sidebar.
watch(() => [isChatsRoute.value, isMobile.value] as const, ([onChats, mobile]) => {
  if (onChats && !mobile) void router.replace({ name: 'channel', params: { channelId: currentChannel.value.id } })
}, { immediate: true })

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

const helperActivity = useThreadHelperActivity(catalogThreads, threadSourceById, selectedThreadId)
const notificationThreads = helperActivity.threads
const threadHelpers = computed(() => collectThreadHelpers(notificationThreads.value, threadSourceById.value))
function refreshHelperActivity() {
  const roots = [
    threadHelpers.value.ownerByChildId[selectedThreadId.value] || (threadHelpers.value.childIds.has(selectedThreadId.value) ? '' : selectedThreadId.value),
    ...notificationThreads.value.filter((thread) => thread.inProgress || pendingServerRequests.value.some((request) => request.threadId === thread.id))
      .map((thread) => threadHelpers.value.ownerByChildId[thread.id] || (threadHelpers.value.childIds.has(thread.id) ? '' : thread.id)),
  ]
  void helperActivity.refresh(roots, pendingServerRequests.value.map((request) => request.threadId))
}
// The Chats tab lists the helpers of the chats at work under them: look them up as it opens (once
// the chats are listed, so it knows which are at work).
watch(() => isChatsRoute.value && projectGroups.value.length > 0, (ready) => { if (ready) refreshHelperActivity() }, { immediate: true })
const selectedHelperParentId = computed(() => {
  const parentId = threadHelpers.value.ownerByChildId[selectedThreadId.value]
    || threadSourceById.value[selectedThreadId.value]?.parentThreadId || selectedThread.value?.parentThreadId || ''
  return parentId === selectedThreadId.value ? '' : parentId
})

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

const isNewChatRoute = computed(() => route.name === 'new-chat')
const isSkillsRoute = computed(() => route.name === 'skills')
const isMcpRoute = computed(() => route.name === 'mcps')
const isPluginsRoute = computed(() => route.name === 'plugins')
const isVoiceRoute = computed(() => route.name === 'voice')
const routeVoiceCode = computed(() => typeof route.params.code === 'string' ? route.params.code : '')

watch(
  isNewChatRoute,
  (isHome) => {
    if (isHome && selectedThreadId.value) {
      void selectThread('')
    }
  },
  { immediate: true, flush: 'sync' },
)

const selectedThreadProjectLabel = computed(() => {
  if (route.name !== 'thread') return ''
  const thread = selectedThread.value
  if (!thread) return ''
  return projectDisplayNameById.value[thread.projectName] ?? thread.projectName
})
const contentTitle = computed(() => {
  if (isSkillsRoute.value) return 'Skills'
  if (isMcpRoute.value) return 'MCP servers'
  if (isPluginsRoute.value) return 'Plugins'
  if (isNewChatRoute.value) return 'New chat'
  if (isVoiceRoute.value) return 'Voice'
  if (isTasksRoute.value) return 'Tasks'
  if (isChatsRoute.value) return 'Chats'
  if (isChannelRoute.value) return routeChannel.value?.name ?? 'Channel'
  if (isTaskRoute.value) return routeTodo.value?.text || 'Task'
  return selectedThread.value?.title || 'Choose a chat'
})
// Phones: a chat, a channel's chat, a task and the chats list scroll under a floating header,
// unless a helper's note sits above the chat.
const phoneHeaderOverlay = computed(() => isMobile.value && !selectedHelperParentId.value
  && (route.name === 'thread' || route.name === 'task' || route.name === 'chats' || (route.name === 'channel' && !channelChatProblem.value)))
const phoneHeaderBackThreadId = computed(() => route.name === 'thread' ? selectedHelperParentId.value : '')
const isChatRoute = computed(() => route.name === 'thread' && Boolean(selectedThreadId.value))
const { openChatDetails } = useChatDetailsSheet()
/** The task whose own chat is open: its header's ✓ marks the task done. Null for every other chat. */
const chatTask = computed(() => taskOfChat(selectedThreadId.value, todosForTasks.value))
/** Under a chat's title, only a live state: Needs input or Working. */
const chatStatus = computed(() => {
  const thread = selectedThread.value
  if ((route.name !== 'thread' && route.name !== 'channel') || !thread) return null
  return chatHeaderStatus({
    needsInput: selectedThreadServerRequests.value.length > 0 || decisionCardThreadIds.value.includes(thread.id),
    inProgress: thread.inProgress,
    hasBackgroundTasks: thread.hasBackgroundTasks,
  })
})
const taskSchedules = useSchedules()
/** A repeating task between runs says its schedule, as its page does: "Repeats daily at 9:00 PM · next today". */
const routeTaskResting = computed(() => {
  const todo = routeTodo.value
  const row = todo ? taskStates.rowsById.value.get(todo.id) : undefined
  const timing = todo ? taskSchedules.repeatTimings.value.get(todo.id) : undefined
  if (!todo || !row || !timing) return null
  return restingRepeatLine(todo, row, timing, clockNow.value, taskSchedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
})
/**
 * A started task's state, as its row in Tasks says it: its chat's open decision, pinned above the
 * reply bar (TaskOpenQuestion), makes it need Jo. Done, it says who ticked it off.
 */
const taskHeaderState = computed(() => {
  const todo = routeTodo.value
  if (!todo) return null
  if (routeTaskResting.value) return { label: routeTaskResting.value.label, tone: 'quiet' as const }
  if (todo.completedAtIso) return { label: taskDoneByLabel(todo, chatTitleFor), tone: 'quiet' as const }
  const row = taskStates.rowsById.value.get(todo.id)
  return row ? { label: row.stateLabel, tone: TASK_STATE_TONES[row.state] } : null
})
/** The task's line for Jo, as its row says it; else "3 updates" once it has some. */
const taskHeaderDetail = computed(() => {
  const todo = routeTodo.value
  if (routeTaskResting.value) return routeTaskResting.value.update
  const line = todo && !todo.completedAtIso ? taskStates.rowsById.value.get(todo.id)?.update ?? '' : ''
  if (line) return line
  const count = todo?.updates.length ?? 0
  if (count > 0) return `${count.toString()} ${count === 1 ? 'update' : 'updates'}`
  return ''
})
/** A tap on the title: a chat's details, the channels, or a task's details. Tasks' title is only its name: its list's title picks the channel. */
function onTitleClick(): void {
  if (isChannelRoute.value) openChannelPicker()
  else if (isTaskRoute.value) openRouteTaskDetails()
  else openChatDetails(selectedThreadId.value)
}
/** A chat's title by id, for the chat a card came from. */
function chatTitleFor(threadId: string): string {
  return notificationThreads.value.find((thread) => thread.id === threadId)?.title.trim() || channelForThread(threadId)?.name || ''
}
/** Each channel's dot in the channels drawer and sidebar: something in it needs Jo, or its chat or a row has news. */
const channelDots = computed(() => channelDotsFor(
  tasksBase.value,
  channelList.value,
  new Set(notificationThreads.value.filter((thread) => thread.unread).map((thread) => thread.id)),
))
/** What each channel's chat is doing while it works or waits on Jo: its row in the drawer and the sidebar, and the Chat tab, say it. */
const channelActivityById = computed(() => channelActivity(channelList.value, taskStates.chatActivity.value, openDecisionByThreadId.value))
/** A channel's dot, as its row in the channel list draws it: a chat waiting on Jo needs him, whatever its tasks say. */
function channelDotFor(channelId: string): ChannelDot | undefined {
  const live = channelActivityById.value[channelId]
  return live && live.state !== 'working' ? 'attention' : channelDots.value[channelId]
}
/** Everything, the desktop sidebar's first destination. */
const everythingChannel = computed(() => channelById(EVERYTHING_CHANNEL_ID) ?? { name: 'Everything', icon: 'layers' as const, color: 'orange' as const })
/** The desktop sidebar's "···" row for the page on show. */
const activeSidebarMenu = computed(() => {
  if (isChatSearchOpen.value) return 'search' as const
  if (isSkillsRoute.value) return 'skills' as const
  if (isMcpRoute.value) return 'mcps' as const
  if (isPluginsRoute.value) return 'plugins' as const
  return null
})

function onSidebarMenu(id: 'search' | 'skills' | 'mcps' | 'plugins' | 'settings'): void {
  if (id === 'search') openChatSearch()
  else if (id === 'skills') openSkillsHub()
  else if (id === 'mcps') openMcpHub()
  else if (id === 'plugins') openPluginsHub()
  else openSettings()
}

/** Wide screens: the screens Tasks opens beside, as Duet's panel opens beside a chat. The Tasks page lists them itself. */
const tasksPanelFits = computed(() => tasksPanelFitsOn(route.name, isMobile.value))
const showTasksPanel = computed(() => tasksPanelFits.value && tasksPanelOpen.value)

function setTasksPanelOpen(open: boolean): void {
  tasksPanelOpen.value = open
  saveFlag(TASKS_PANEL_STORAGE_KEY, open)
}

function setSessionsExpanded(expanded: boolean): void {
  sessionsExpanded.value = expanded
  saveFlag(SESSIONS_EXPANDED_STORAGE_KEY, expanded)
}
const chatStatusForTasks = computed(() => chatStatusReader(taskStates.chatActivity.value))
const tasksBase = computed(() => ({
  todos: todosForTasks.value,
  cards: inboxCards.items.value,
  openedCardIds: inboxCards.openedIds.value,
  seenKeys: taskSeen.seenKeys.value,
  answeringCardIds: inboxCards.answeringIds.value,
  chatStatus: chatStatusForTasks.value,
  chatTitle: chatTitleFor,
  repeats: taskSchedules.repeatTimings.value,
  timeZone: taskSchedules.snapshot.value?.timeZone,
  now: clockNow.value,
}))
/** Everything's Tasks, for the tab's dot and the sidebar's count. */
const everythingTasks = computed(() => buildTasks({ ...tasksBase.value, scope: EVERYTHING_SCOPE }))
const tasksNeedYou = computed(() => tasksNeedingYou(everythingTasks.value))
/** Chats Chats never lists: a channel's, which its channel shows, and a started task's own, which its task shows. */
const unlistedChatIds = computed(() => new Set([...channelThreadIds.value, ...taskChatThreadIdSet.value]))
/** Jo's own chats waiting on him: an approval or a question, or a decision from a chat that has finished replying. */
const chatsNeedYouIds = computed(() => [...new Set([
  ...taskStates.activity.value.requestAttention.map((item) => item.threadId),
  ...decisionCardThreadIds.value,
])].filter((threadId) => !unlistedChatIds.value.has(threadId)))
/** Whether the chats show: a phone's Chats tab, or a wide screen's open sidebar. */
const chatsShowing = computed(() => (isMobile.value ? isChatsRoute.value : !isSidebarCollapsed.value))
/** Whether Codex and Claude can run chats: This Mac and its banner in Chats, read again while Chats shows. */
const macHealth = useProviderHealth({
  open: chatsShowing,
  inUse: computed(() => ({
    claude: notificationThreads.value.some((thread) => providerForThreadId(thread.id) === 'anthropic'),
    codex: notificationThreads.value.some((thread) => providerForThreadId(thread.id) === 'openai'),
    opencode: notificationThreads.value.some((thread) => providerForThreadId(thread.id) === 'opencode'),
  })),
})
const tabDots = computed(() => {
  const dots: Partial<Record<PhoneTab, 'attention' | 'unread' | 'working'>> = {}
  const tasks = tasksDot(everythingTasks.value)
  if (tasks) dots.tasks = tasks
  const channelThread = currentChannel.value.threadId ? notificationThreads.value.find((thread) => thread.id === currentChannel.value.threadId) : null
  const chat = chatTabDot({ activity: channelActivityById.value, currentUnread: channelThread?.unread === true, onChatTab: phoneTab.value === 'chat' })
  if (chat) dots.chat = chat
  const chats = chatsTabDot({
    needsYou: chatsNeedYouIds.value,
    unread: taskStates.activity.value.unreadActivity.map((item) => item.threadId),
    channelThreadIds: unlistedChatIds.value,
    healthProblems: macHealth.problems.value.length,
  })
  if (chats) dots.chats = chats
  return dots
})
const workspaceSummaryRef = ref<InstanceType<typeof WorkspaceSummaryButton> | null>(null)
/**
 * Opens the sidebar on one of its cards, scrolled into view with a brief highlight: the first
 * selector found. Phones show the sidebar as the Chats tab.
 */
function revealSidebarCard(selectors: string[]): void {
  if (isMobile.value) openChats()
  else {
    setSidebarCollapsed(false)
    setSessionsExpanded(true)
  }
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

/** Settings' "Accounts and usage": Settings makes way for the Accounts card. */
const settingsSheet = useSettingsSheet()
function openAccountsFromSettings(): void {
  settingsSheet.open.value = false
  showAccounts()
}

// --- A chat's "⋯" (phones) ----------------------------------------------------------------

/** The last finished reply, which Fork carries on from in a new chat; null while one can't fork. */
const forkTurnIndex = computed(() => {
  if (isSelectedThreadInProgress.value || isRollingBack.value || isForkingThread.value) return null
  return [...messages.value].reverse().find((message) => message.role === 'assistant' && typeof message.turnIndex === 'number')?.turnIndex ?? null
})
const chatMoreHeading = computed(() => (selectedThread.value ? { title: selectedThread.value.title, detail: selectedThreadProjectLabel.value } : null))
/**
 * A chat's ⋯, as Duet's More sheet: Stop while it replies, Rename, Pin, Fork from its last reply,
 * then what its last reply changed and its folder's summary when they apply, and Archive, after a
 * second tap. A helper's chat has only the last two kinds: its parent chat runs it. The actions are
 * the ones Chats rows take (renameThread, togglePinIntent, archiving with the pin taken off) and the
 * conversation's fork.
 */
const chatMoreActions = computed<MoreAction[]>(() => {
  const thread = selectedThread.value
  if (!thread) return []
  const own = !selectedHelperParentId.value
  const pinned = pinnedThreadIds.value.includes(thread.id)
  const actions: MoreAction[] = []
  if (own && isSelectedThreadInProgress.value) actions.push({ id: 'stop', label: 'Stop', icon: Square, danger: true })
  if (own) {
    actions.push({ id: 'rename', label: 'Rename', icon: Pencil, renames: true })
    actions.push({ id: 'pin', label: pinned ? 'Unpin' : 'Pin', icon: pinned ? PinOff : Pin })
  }
  if (own && forkTurnIndex.value !== null) actions.push({ id: 'fork', label: 'Fork', note: 'Carry on from the last reply in a new chat', icon: GitFork })
  if (showWorkspaceSummary.value && latestTurnReviewChanges.value) actions.push({ id: 'changes', label: 'Changes', note: 'What the last reply changed', icon: FileDiff, opens: true })
  if (showWorkspaceSummary.value) actions.push({ id: 'summary', label: 'Summary', note: 'Branch and uncommitted changes', icon: ListTree, opens: true })
  if (own) actions.push({ id: 'archive', label: 'Archive', icon: Archive, danger: true, confirm: 'Tap again to archive' })
  return actions
})

function onChatMoreAction(id: string): void {
  const threadId = selectedThreadId.value
  if (!threadId) return
  if (id === 'stop') onInterruptTurn()
  else if (id === 'pin') updatePinnedThread(togglePinIntent(threadId, pinnedThreadIds.value))
  else if (id === 'fork' && forkTurnIndex.value !== null) void onForkThread({ turnIndex: forkTurnIndex.value, target: 'workspace' })
  else if (id === 'changes') void nextTick(() => workspaceSummaryRef.value?.openChanges())
  else if (id === 'summary') void nextTick(() => workspaceSummaryRef.value?.openSummary())
  else if (id === 'archive') void archiveSelectedChat(threadId)
}

function renameSelectedChat(name: string): void {
  if (selectedThreadId.value) onRenameThread({ threadId: selectedThreadId.value, name })
}

/** Archive from the chat's ⋯: back where Jo came from first, so the page never shows the chat gone; its pin goes with it, as in Chats. */
async function archiveSelectedChat(threadId: string): Promise<void> {
  if (pinnedThreadIds.value.includes(threadId)) updatePinnedThread({ threadId, pinned: false })
  await goBack()
  onArchiveThread(threadId)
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
  route.name === 'thread'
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
const composerThreadContextId = computed(() => (isNewChatRoute.value ? '__new-thread__' : selectedThreadId.value))
const composerBackgroundTasks = computed(() => (isNewChatRoute.value ? [] : selectedThreadBackgroundTasks.value))
const composerThreadTokenUsage = computed(() => (isNewChatRoute.value ? null : selectedThreadTokenUsage.value))
const composerCostUsd = computed(() => (isNewChatRoute.value ? null : selectedThreadCostUsd.value))
const composerReplyModel = computed(() => (isNewChatRoute.value ? null : selectedThreadReplyModel.value))
const composerCwd = computed(() => {
  if (isNewChatRoute.value) return newThreadCwd.value.trim()
  return selectedThread.value?.cwd?.trim() ?? ''
})
// A chat keeps its provider: Codex chats offer Codex models, Claude chats Claude models, OpenCode chats OpenCode models.
const composerProvider = computed<ChatProvider>(() => (isNewChatRoute.value || !selectedThreadId.value)
  ? providerForModelId(selectedModelId.value, availableModels.value)
  : providerForThreadId(selectedThreadId.value))
const composerModelIds = computed(() => (isNewChatRoute.value || !selectedThreadId.value)
  ? availableModelIds.value
  : availableModelIds.value.filter((id) => providerForModelId(id, availableModels.value) === composerProvider.value))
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
const isSelectedThreadInProgress = computed(() => !isNewChatRoute.value && selectedThread.value?.inProgress === true)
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
onMounted(() => {
  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener('keyup', onWindowKeyUp)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('pageshow', onAppResume)
  document.addEventListener('visibilitychange', onAppResume)
  void initialize()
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
  void refreshProviderHealth()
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

async function onSubmitQuestionAnswer(threadId: string, text: string): Promise<void> {
  if (threadId !== selectedThreadId.value) throw new Error('Open the question’s chat before answering.')
  requestBrowserTurnNotificationsPermission()
  await sendQuestionAnswer(threadId, text)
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

/** Opens a chat where it lives: a channel's chat in its Chat tab, any other chat full screen. */
function onSelectThread(threadId: string): void {
  if (!threadId) return
  if (isMobile.value) setSidebarCollapsed(true)
  if (routeTargetThreadId.value === threadId && (route.name === 'thread' || route.name === 'channel')) return
  void router.push(chatRoute(threadId, channelList.value))
}

/**
 * A channel's Chat tab. Picked from the drawer while Tasks is open, it shows that channel's tasks
 * instead; the desktop sidebar's channels always open their chat.
 */
function openChannel(channelId: string, options: { fromSidebar?: boolean } = {}): void {
  setCurrentChannel(channelId)
  channelPickerOpen.value = false
  if (isMobile.value) setSidebarCollapsed(true)
  if (isTasksRoute.value && !options.fromSidebar) return
  if (routeChannelId.value === channelId) return
  void router.push({ name: 'channel', params: { channelId } })
}

function openTasks(): void {
  if (isMobile.value) setSidebarCollapsed(true)
  if (!isTasksRoute.value) void router.push({ name: 'tasks' })
}

function openChats(): void {
  if (!isChatsRoute.value) void router.push({ name: 'chats' })
}

/** The phone's tabs: the channel's chat, its tasks, and the Mac mini's chats. */
function onSelectTab(tab: PhoneTab): void {
  if (tab === 'chat') void router.push({ name: 'channel', params: { channelId: currentChannel.value.id } })
  else if (tab === 'tasks') openTasks()
  else openChats()
}

/** The phone's ☰ and the channel's name open the channels drawer; a wide screen, the channel picker. */
function openChannelPicker(): void {
  if (isMobile.value) setSidebarCollapsed(false)
  else channelPickerOpen.value = true
}

function createChannelSheet(): void {
  channelPickerOpen.value = false
  if (isMobile.value) setSidebarCollapsed(true)
  channelSheet.value = { open: true, channel: null }
}

function editChannel(channel: Channel): void {
  channelPickerOpen.value = false
  if (isMobile.value) setSidebarCollapsed(true)
  channelSheet.value = { open: true, channel }
}

/** A new channel opens at once in the Chat tab; an edited one stays where it was. */
function onChannelSaved(channel: Channel): void {
  const created = channelSheet.value.channel === null
  channelSheet.value = { open: false, channel: null }
  if (!created) return
  setCurrentChannel(channel.id)
  void router.push({ name: 'channel', params: { channelId: channel.id } })
}

function onChannelDeleted(channelId: string): void {
  channelSheet.value = { open: false, channel: null }
  if (routeChannelId.value === channelId) void router.replace({ name: 'channel', params: { channelId: EVERYTHING_CHANNEL_ID } })
}

function retryChannelChat(): void {
  if (routeChannel.value) void openChannelChat(routeChannel.value.id)
}

/**
 * Who sent a relayed message: a channel opens its Chat tab, a chat opens full screen, and a task Jo
 * commented on opens its page. The message
 * names its sender as its head does (see headName); a chat is most often the one that follows the
 * task whose chat shows the message, so that one wins over others of the same name.
 */
function openRelaySender(from: TaskMessageSender): void {
  if (from.kind === 'task') {
    const todo = todosForTasks.value.find((entry) => headName(entry.text) === from.name)
    if (todo) openTask(todo.id)
    return
  }
  if (from.kind === 'channel') {
    const channel = channelList.value.find((entry) => headName(entry.name) === from.name)
    if (channel) openChannel(channel.id)
    return
  }
  const named = (threadId: string): boolean => headName(chatTitleFor(threadId)) === from.name
  const follower = todosForTasks.value.find((todo) => todo.threadId && todo.threadId === routeTargetThreadId.value)?.suggestedByThreadId
  const threadId = follower && named(follower)
    ? follower
    : notificationThreads.value.find((thread) => headName(thread.title) === from.name)?.id
  if (threadId) onSelectThread(threadId)
}

/**
 * The back button of a full-screen page: back where Jo came from in the app; with nothing to go back
 * to, the tab the page belongs to.
 */
async function goBack(): Promise<void> {
  if (backAction(window.history.state as unknown) !== 'history') {
    await router.replace(isTaskRoute.value ? { name: 'tasks' } : { name: 'chats' })
    return
  }
  await backInHistory()
}

/** One step back in the app's history, resolved once that page shows (or after a second at most). */
function backInHistory(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      stop()
      window.clearTimeout(timer)
      resolve()
    }
    const stop = router.afterEach(done)
    const timer = window.setTimeout(done, 1000)
    router.back()
  })
}

// --- A started task's sheet (phones) ------------------------------------------------------

/**
 * Phones show a started task as an iOS page sheet over the screen it was opened from: a still
 * copy of that screen recedes behind it, a pull down from the header (or from the conversation
 * scrolled to its top) slides the sheet away, and the app goes back to that screen.
 */
const taskSheet = computed(() => isMobile.value && isTaskRoute.value)
const contentRootRef = ref<HTMLElement | null>(null)
const presentingScreenRef = ref<HTMLElement | null>(null)
const presentingDimStyle = ref<Record<string, string>>({})
let presentingSnapshot: ScreenSnapshot | null = null

function showPresenting(amount: number, transition: string): void {
  recedeScreen(presentingScreenRef.value, amount, transition)
  presentingDimStyle.value = { opacity: String(amount), transition: transition === 'none' ? 'none' : `opacity ${transition}` }
}

const taskSheetDrag = useSheetDrag({
  sheet: contentRootRef,
  scroller: () => contentRootRef.value?.querySelector<HTMLElement>('.conversation-list') ?? null,
  // The floating header lets taps through to the chat, so its place, not its element, marks it.
  isHandle: (_target, point) => {
    const header = contentRootRef.value?.querySelector('.content-header')
    return Boolean(header && point.y <= header.getBoundingClientRect().bottom)
  },
  enabled: () => taskSheet.value,
  onDismiss: () => void leaveTaskSheet(),
  onProgress: (progress, transition) => showPresenting(1 - progress, transition),
})

/** After the sheet slid away: back to the screen it covers, then the sheet's place is the page's again. */
async function leaveTaskSheet(): Promise<void> {
  await goBack()
  await nextTick()
  taskSheetDrag.reset()
}

// The screen a task is opened from, copied just before the task's page replaces it.
const stopSnapshots = router.beforeEach((to, from) => {
  if (isMobile.value && to.name === 'task' && from.name !== 'task' && from.matched.length > 0) {
    const screen = document.querySelector<HTMLElement>('.desktop-main')
    presentingSnapshot = screen ? snapshotScreen(screen) : null
  }
})
onUnmounted(stopSnapshots)

// The floating ask card moves down with the sheet's header (ChatPip.vue).
watch(taskSheet, (sheet) => document.documentElement.classList.toggle('has-task-sheet', sheet), { immediate: true })

watch(taskSheet, async (sheet, wasSheet) => {
  if (!sheet) {
    if (wasSheet) taskSheetDrag.reset()
    presentingSnapshot = null
    return
  }
  await nextTick()
  if (presentingScreenRef.value && presentingSnapshot) showSnapshot(presentingScreenRef.value, presentingSnapshot)
  if (wasSheet) return
  // Rises with the sheet; with reduced motion the sheet is simply there and the screen receded.
  showPresenting(1, 'none')
  taskSheetDrag.present()
}, { flush: 'post' })

function failTaskAction(todoId: string, cause: unknown, fallback: string): void {
  taskActionError.value = { todoId, message: cause instanceof Error ? cause.message : fallback }
}

/** ✓ in a started task's header: the task is done, then back to where it was opened from. */
async function toggleRouteTaskDone(): Promise<void> {
  const todo = routeTodo.value
  if (!todo) return
  const completing = !todo.completedAtIso
  taskActionError.value = null
  try {
    await updateTodoItem(todo.id, { completed: completing })
    if (completing) await leaveTask()
  } catch (cause) {
    failTaskAction(todo.id, cause, completing ? 'Couldn’t mark the task done' : 'Couldn’t bring the task back')
  }
}

/** ✓ in the header of a task's own chat: the task is done, or back. The chat stays open. */
async function toggleChatTaskDone(): Promise<void> {
  const todo = chatTask.value
  if (!todo) return
  const completing = !todo.completedAtIso
  taskActionError.value = null
  try {
    await updateTodoItem(todo.id, { completed: completing })
  } catch (cause) {
    failTaskAction(todo.id, cause, completing ? 'Couldn’t mark the task done' : 'Couldn’t bring the task back')
  }
}

/** An edit from the task's details, saved to the task it was made on even if Jo has moved on. */
async function saveRouteTask(edit: TaskEdit): Promise<void> {
  try {
    await updateTodoItem(edit.todoId, edit.patch)
  } catch (cause) {
    failTaskAction(edit.todoId, cause, 'Couldn’t save the task')
  }
}

/**
 * A task's own rows in its ⋯ (TaskMenu) on its page, after the task's own (Not yet first, Rename,
 * Move to another channel): its details, and Delete, after a second tap. Its conversation is on the
 * page already, so there is no chat to open apart; deleting the task sends its conversation to
 * Archive (taskChatArchive.ts), where it stays findable.
 */
const routeTaskMenuRows = computed<MoreAction[]>(() => [
  { id: 'details', label: 'Details', note: 'Steps, decisions and updates, resources', icon: TextAlignStart, opens: true },
  { id: 'delete', label: 'Delete task', ...(taskThreadId.value ? { note: 'Its conversation goes to Archive' } : {}), icon: Trash2, danger: true, confirm: 'Tap again to delete' },
])

function onTaskMenuAction(id: string): void {
  if (id === 'dismiss') void leaveTask()
  else if (id === 'note') (taskDetailsRef.value ?? taskDeskRef.value)?.editNote()
  else if (id === 'details') openRouteTaskDetails()
  else if (id === 'delete') void deleteRouteTask()
}

/**
 * The ⋯ sheet's Delete, after its second tap: goes back and deletes the task (its conversation goes
 * to Archive), leaving first, so the page never shows the task gone. If the delete fails, the task
 * is back in its list, and opens again saying why.
 */
async function deleteRouteTask(): Promise<void> {
  const todo = routeTodo.value
  if (!todo) return
  taskActionError.value = null
  await leaveTask()
  try {
    await removeTodoItem(todo.id)
  } catch (cause) {
    failTaskAction(todo.id, cause, 'Couldn’t delete the task')
    openTask(todo.id)
  }
}

/** The task's brief heads its page: Details, and a tap on the title, scroll back up to it. */
function openRouteTaskDetails(): void {
  taskMenuOpen.value = false
  void nextTick(() => document.querySelector('.task-details')?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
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

/**
 * Deletes a chat for good, from its row: null once it's gone, else why not, in plain words, and
 * what Jo can do (chatDelete.ts). The server keeps a chat that is replying, or open in another
 * Claude app on this Mac.
 */
async function deleteChat(threadId: string): Promise<DeleteRefusal | null> {
  try {
    await deleteThreadById(threadId)
    return null
  } catch (cause) {
    return deleteRefusal(cause)
  }
}

/** Stop and delete: the chat's reply stops, then the chat goes once it has stopped. */
function stopAndDeleteChat(threadId: string): Promise<DeleteRefusal | null> {
  return stopThenDelete({ stop: () => stopThreadById(threadId), remove: () => deleteThreadById(threadId) })
}

function onUnarchiveThread(threadId: string): void {
  void unarchiveThreadById(threadId)
}

function onRenameThread(payload: { threadId: string; name: string }): void {
  void renameThread(payload.threadId, payload.name)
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
  if (!isNewChatRoute.value) {
    await router.push({ name: 'new-chat' })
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
  if (!isNewChatRoute.value) {
    await router.push({ name: 'new-chat' })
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
  if (pendingVoiceAgent && isNewChatRoute.value) applyVoiceAgent(pendingVoiceAgent)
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

/** Where a voice message is typed in: the chat on show (a chat, a channel's or a task's), else a new chat. */
function currentVoiceTarget(): VoiceTarget {
  return routeTargetThreadId.value ? { route: 'thread', threadId: routeTargetThreadId.value } : { route: 'home' }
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
  if (delivery.state === 'sent' && delivery.kind === 'new_chat' && delivery.threadId && voiceDelivery.value?.draftKey === NEW_THREAD_DRAFT_KEY && isNewChatRoute.value) {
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
  () => [route.name, voiceCodeFromQuery(route.query), routeTargetThreadId.value, selectedThreadId.value] as const,
  ([name, code, threadId, selectedId]) => {
    // An ?activity= link shows its voice result in Chats instead.
    if (!code || route.query.activity !== undefined) return
    if (name === 'new-chat') void applyVoiceLink(code, { route: 'home' })
    // Wait until the chat is open (a channel's chat opens in its Chat tab); an unknown chat falls
    // back to a new chat with the code kept.
    else if (threadId && selectedId === threadId) void applyVoiceLink(code, { route: 'thread', threadId })
  },
  { immediate: true },
)

let openingActivityLink = ''

/**
 * `?activity=<section>[&voice=<code>]`, from old pushes, Telegram and voice results, opens Chats on
 * that section, with what a voice command heard. The to-do list and cards live in Tasks:
 * `?activity=todos` opens Tasks, and `&card=<id>` that card's sheet there.
 */
async function openActivityLink(link: ActivityLink): Promise<void> {
  const landing = activityLinkLanding(link, route.query, isMobile.value)
  if (landing.kind === 'tasks') {
    await router.replace(landing.route)
    return
  }
  if (openingActivityLink === route.fullPath) return
  openingActivityLink = route.fullPath
  try {
    await router.replace(landing.route)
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
  showChatsLanding({ focus: landing.focus, voice })
}

watch(
  () => activityLinkFromQuery(route.query),
  (link) => {
    if (link) void openActivityLink(link)
  },
  { immediate: true },
)

// --- Chats: where a link or a voice command lands, and its voice mic ---------------------------

/** Chats opened on a section by a link or a voice command, until Jo leaves it. */
const chatsLanding = ref<(ChatsLanding & { key: number }) | null>(null)
let chatsLandingCount = 0
/** What Chats' voice command mic is doing. */
const chatsMicStatus = ref<VoiceMicStatus>(IDLE_MIC_STATUS)
/** Chats' mic: the phone's header has it, the desktop sidebar's controls otherwise; never both at once. */
const chatsMicRef = ref<{ retry: () => void } | null>(null)

function showChatsLanding(landing: ChatsLanding): void {
  chatsLanding.value = { ...landing, key: ++chatsLandingCount }
  if (isMobile.value) openChats()
  else {
    // The section a link lands on is one of Show all's.
    setSidebarCollapsed(false)
    setSessionsExpanded(true)
  }
}

// The landing note stays until Jo moves on: to another page, or into a chat.
watch(() => route.fullPath, () => {
  if (isMobile.value && route.name === 'chats') return
  if (!openingActivityLink) chatsLanding.value = null
})

/** A command said into Chats' mic: lists and "didn't catch that" stay in Chats; the rest opens its page. */
function onChatsVoiceResult(response: VoiceCommandResponse): void {
  const plan = planChatsVoiceLanding(response.result, response.url)
  if (plan.kind === 'chats') showChatsLanding(plan.landing)
  else onNavigateVoiceResult(plan.url)
}

// --- The floating ask card, push alerts on this device, and what a chat's opening reads -----------

/** Open decision cards, which need Jo as a waiting approval or question does. */
const decisionCards = computed(() => shownInboxCards(inboxCards.items.value, clockNow.value, inboxCards.answeringIds.value).filter((card) => card.kind === 'decision'))
const chatPip = useChatPip({ activity: taskStates.activity, activeThreadId: selectedThreadId, decisionCards })
const PIP_ROUTES = new Set(['new-chat', 'thread', 'channel', 'task'])
const shownPip = computed(() => (PIP_ROUTES.has(String(route.name)) ? chatPip.card.value : null))

/** The floating card opens its chat, or the inbox card a decision stands for. */
function openPip(threadId: string): void {
  const cardId = shownPip.value?.threadId === threadId ? shownPip.value.cardId : ''
  if (cardId) inboxCards.openCard(cardId)
  else onSelectThread(threadId)
}

const { initializeWebPushNotifications } = useWebPushNotifications()
void initializeWebPushNotifications()

const activityFeed = useChatActivityFeed()
// Opening a chat reads its alerts too.
watch(selectedThreadId, (threadId) => { if (threadId) void activityFeed.markThreadHistoryRead(threadId) }, { immediate: true })

/** Chats' unread marks come with the push history: read again while Chats shows, as chats start, finish and are read. */
const threadActivitySignature = computed(() => notificationThreads.value.map((thread) => `${thread.id}:${thread.inProgress || thread.hasBackgroundTasks ? '1' : '0'}:${thread.unread ? '1' : '0'}`).join('|'))
let historyRefreshTimer: ReturnType<typeof setTimeout> | null = null
watch(() => [chatsShowing.value, threadActivitySignature.value] as const, ([showing]) => {
  if (!showing) return
  if (historyRefreshTimer) clearTimeout(historyRefreshTimer)
  historyRefreshTimer = setTimeout(() => {
    historyRefreshTimer = null
    void activityFeed.refreshHistory()
  }, 350)
})
onUnmounted(() => { if (historyRefreshTimer) clearTimeout(historyRefreshTimer) })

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
    voiceBanner.value = { ...banner, note: error instanceof Error ? error.message : 'Couldn’t start the chat.' }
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

function setSidebarCollapsed(nextValue: boolean): void {
  if (isSidebarCollapsed.value === nextValue) return
  isSidebarCollapsed.value = nextValue
  saveSidebarCollapsed(nextValue)
}

function onWindowKeyDown(event: KeyboardEvent): void {
  if (event.key === shortcutModifierKey) {
    isCommandKeyHeld.value = true
  }
  if (event.defaultPrevented) return
  // Either key opens these, as it always has on a Mac; on Linux, Hyprland keeps Super, so it's Ctrl.
  if (!event.ctrlKey && !event.metaKey) return
  if (event.shiftKey || event.altKey) return

  if (event.key.toLowerCase() === 'k') {
    event.preventDefault()
    if (!event.repeat) openChatSearch()
    return
  }

  // ⌘J shows the chats: a phone's Chats tab, or a wide screen's sidebar, which it hides again.
  if (event.key.toLowerCase() === 'j') {
    event.preventDefault()
    if (event.repeat) return
    if (isMobile.value) openChats()
    else setSidebarCollapsed(!isSidebarCollapsed.value)
    return
  }

  if (event.key.toLowerCase() === 'u') {
    event.preventDefault()
    if (!event.repeat) {
      threadComposerRef.value?.toggleDictation()
    }
    return
  }

  // ⌘1–9 open the chats in the order Chats numbers them.
  const shortcutIndex = getThreadShortcutIndex(event)
  if (shortcutIndex >= 0) {
    const threadId = shortcutThreadIds.value[shortcutIndex]
    if (!threadId) return
    event.preventDefault()
    onSelectThread(threadId)
    return
  }
}

function onWindowKeyUp(event: KeyboardEvent): void {
  if (event.key === shortcutModifierKey) {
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
  if (isNewChatRoute.value) {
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
  // A message typed into a channel's earlier chat goes to the channel's chat on duty, which the page
  // opens; one typed into a moved task's earlier chat, to the task's chat now.
  const channel = earlierChannel.value
  if (channel) {
    void sendToChannelOnDuty(channel.id, () => sendMessageToSelectedThread(text, payload.imageUrls, payload.skills, payload.mode, payload.fileAttachments, payload.responseTextAnnotations, payload.plugins, payload.threads))
    return
  }
  const task = earlierTask.value
  if (task?.threadId) {
    void sendToTaskChat(task.id, task.threadId, () => sendMessageToSelectedThread(text, payload.imageUrls, payload.skills, payload.mode, payload.fileAttachments, payload.responseTextAnnotations, payload.plugins, payload.threads))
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

/** Opens the channel, and sends once its chat on duty is the chat on show. */
async function sendToChannelOnDuty(channelId: string, send: () => Promise<void>): Promise<void> {
  const threadId = await openChannelChat(channelId)
  if (!threadId) return
  await router.push({ name: 'channel', params: { channelId } })
  if (await whenSelected(threadId)) await send()
}

async function sendToTaskChat(todoId: string, threadId: string, send: () => Promise<void>): Promise<void> {
  await router.push(taskRoute(todoId))
  if (await whenSelected(threadId)) await send()
}

/** Resolves true once `threadId` is the chat on show, or false after a few seconds. */
function whenSelected(threadId: string, timeoutMs = 5_000): Promise<boolean> {
  if (selectedThreadId.value === threadId) return Promise.resolve(true)
  return new Promise((resolve) => {
    let stop: (() => void) | null = null
    const timer = setTimeout(() => {
      stop?.()
      resolve(false)
    }, timeoutMs)
    stop = watch(selectedThreadId, (selected) => {
      if (selected !== threadId) return
      clearTimeout(timer)
      stop?.()
      resolve(true)
    })
  })
}

async function onSetGoal(payload: { objective: string }): Promise<void> {
  const objective = payload.objective.trim()
  if (!objective) return

  requestBrowserTurnNotificationsPermission()
  if (isNewChatRoute.value) {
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
  if (isNewChatRoute.value) return
  void clearGoalForSelectedThread()
}

function onUpdateGoalStatus(payload: { status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete' }): void {
  if (isNewChatRoute.value) return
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
      if (!isPath && !baseDir) throw new Error('Choose a folder first, then try again.')
      projectRegistrationRequest.value = {
        path: isPath ? normalizedInput : joinPath(baseDir, normalizedInput),
        createIfMissing: !isPath,
        label: isPath ? '' : normalizedInput,
      }
    }
    const request = projectRegistrationRequest.value!
    const normalizedPath = await openProjectRoot(request.path, request)
    if (!normalizedPath) throw new Error('The folder wasn’t confirmed. Try again.')
    newThreadCwd.value = normalizedPath
    saveNewThreadCwd(normalizedPath)
    pinProjectToTop(getPathLeafName(normalizedPath))
    projectRegistrationRequest.value = null
    void refreshDefaultProjectName()
  } catch (error) {
    projectRegistrationError.value = error instanceof Error ? error.message : 'Couldn’t open this folder. Try again.'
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
    const home = await getHostHome()
    homeDirectory.value = home.path
    hostName.value = home.hostName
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
  void interruptSelectedThreadTurn()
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

function loadFlag(key: string): boolean {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(key) === '1'
}

function saveFlag(key: string, value: boolean): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(key, value ? '1' : '0')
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
  if (type === 'fileChange') return false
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

/** A sync asked for while one ran: run again once it ends, for what changed meanwhile. */
let routeSyncRequested = false

async function syncThreadSelectionWithRoute(loadInitialMessages = false): Promise<void> {
  if (isRouteSyncInProgress.value) {
    routeSyncRequested = true
    return
  }
  isRouteSyncInProgress.value = true
  routeSyncRequested = false
  const requestedRoute = route.fullPath
  // A channel's chat or a task's chat can become known after the route did.
  const requestedTarget = routeTargetThreadId.value

  try {
    // A channel's chat lives in its Chat tab, so a link to it opens the channel. An earlier chat of
    // the channel opens as itself only from "Earlier in this channel", to be read.
    if (route.name === 'thread') {
      const channel = channelForThread(routeThreadId.value)
      if (channel && !(route.query.earlier === '1' && earlierChannelOf(routeThreadId.value))) {
        await router.replace({ name: 'channel', params: { channelId: channel.id }, query: route.query })
        return
      }
    }

    const threadId = routeTargetThreadId.value
    if (!threadId) {
      if (selectedThreadId.value !== '') await selectThread('')
      return
    }

    if (!knownThreadIdSet.value.has(threadId)) {
      try {
        // A newly spawned child, a channel's new chat or a task's chat may not have reached the list yet.
        const thread = await getThreadSummary(threadId)
        if (route.fullPath === requestedRoute) await selectThreadFromSearch(thread)
      } catch {
        if (route.fullPath !== requestedRoute) return
        // A channel's or a task's chat with nothing written yet still opens, ready for a first message.
        if (route.name !== 'thread') {
          if (selectedThreadId.value !== threadId) await selectThread(threadId)
          return
        }
        // Keep a voice code so its message still lands in the new-chat composer.
        await router.replace({ name: 'home', query: voiceQueryOnly(route.query) })
      }
      return
    }

    if (selectedThreadId.value !== threadId || loadInitialMessages) {
      await selectThread(threadId)
    }
  } finally {
    isRouteSyncInProgress.value = false
    if (routeSyncRequested || route.fullPath !== requestedRoute || routeTargetThreadId.value !== requestedTarget) void syncThreadSelectionWithRoute()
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
      routeTargetThreadId.value,
      isLoadingThreads.value,
      knownThreadIdSet.value.has(routeTargetThreadId.value),
      selectedThreadId.value,
      channelList.value.map((channel) => `${channel.id}:${channel.threadId ?? ''}`).join(),
    ] as const,
  async () => {
    if (!hasInitialized.value) return
    await syncThreadSelectionWithRoute()
  },
)

/** A chat the app opened on its own (a fork, a new chat): show it where it lives. */
watch(
  () => selectedThreadId.value,
  async (threadId) => {
    if (!hasInitialized.value) return
    if (isRouteSyncInProgress.value) return
    if (route.name !== 'thread' && route.name !== 'channel' && route.name !== 'task') return
    if (threadId === routeTargetThreadId.value) return

    if (!threadId) {
      if (route.name === 'thread') await router.replace({ name: 'home' })
      return
    }
    await router.replace(chatRoute(threadId, channelList.value))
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
  () => isSkillsRoute.value || isMcpRoute.value || isPluginsRoute.value,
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

/* Wide screens: Duet's sidebar (DesktopSidebar) fills the column and scrolls inside it, between its wordmark and its account. */
.sidebar-root.is-desk {
  height: 100%;
  min-height: 0;
  padding: 0;
  gap: 0;
}

.sidebar-root.is-desk .sidebar-health {
  margin: 4px 2px 10px;
}

.sidebar-root.is-desk .sidebar-mac {
  margin-top: 4px;
}

.sidebar-root.is-desk .sidebar-rate-limits {
  margin-top: 14px;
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

.sidebar-health {
  @apply flex flex-col gap-2;
}

.sidebar-mac {
  @apply mt-3;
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

.helper-chat-context { flex: 0 0 auto; margin: 0 12px; padding: 8px 10px; border: 1px solid var(--border-soft); border-radius: 10px; color: var(--text-secondary); font-size: 12px; }
.helper-chat-links { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.helper-chat-links > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.helper-chat-links > button { flex-shrink: 0; min-height: 44px; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.helper-chat-context p { margin: 5px 0 0; }
@media (max-width: 640px) { .helper-chat-context { margin: 0 8px; padding: 0 8px; } .helper-chat-context p { margin: 0; } }

.content-thread {
  @apply flex-1 min-h-0;
  overscroll-behavior: none;
}

.composer-with-queue {
  @apply w-full;
  overscroll-behavior: none;
}

/* In a channel's earlier chat: where a message typed here goes. */
.earlier-chat-note {
  margin: 0 auto 8px;
  padding: 0 16px;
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

  /* The Chats header's mic floats like the round buttons beside it, and turns red while it records. */
  .voice-command-mic.phone-header-mic:not(.is-recording) {
    width: 40px;
    height: 40px;
    border: 0;
    background: var(--float-bg);
    color: var(--text-primary);
    box-shadow: 0 0 0 1px var(--float-border), var(--shadow-float);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
  }

  .voice-command-mic.phone-header-mic {
    width: 40px;
    height: 40px;
  }

  /* A 44 px target around the 40 px circle, as the round buttons have; recording draws its rings here instead. */
  .voice-command-mic.phone-header-mic:not(.is-recording)::after {
    content: '';
    position: absolute;
    inset: -2px;
    border-radius: inherit;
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
 * with "⋯" (summary) and the ✓.
 */
.content-header-tools {
  display: flex;
  align-items: center;
  gap: 2px;
}

.content-header-tools:empty {
  display: none;
}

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

.content-header-tools :deep(.workspace-summary-trigger:hover),
.content-header-tools :deep(.workspace-summary-trigger[aria-expanded='true']) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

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
.content-header-tools.is-phone :deep(.task-done-button) {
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

.content-header-tools.is-phone :deep(.task-done-button.is-done) {
  padding: 4px 2px;
  background-color: var(--text-primary);
  background-clip: content-box;
  color: var(--content-bg);
}

.content-header-tools.is-phone :deep(svg) {
  width: 21px;
  height: 21px;
  stroke-width: 1.75;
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

/* The phone's ☰ drawer: the channels, as Duet lists them. */
.channels-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 12px 20px;
}

.channels-drawer-title {
  margin: 0;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 24px;
  line-height: 1.2;
}

/* The Chats tab: the sidebar as a page, with Duet's larger rows (DesktopLayout styles them). */
.sidebar-root.is-phone-page {
  min-height: 0;
  padding: 4px 10px 16px;
}

/* Duet's "+ New session": a card of its own at the top of the Chats tab. */
.sidebar-root.is-phone-page .sidebar-primary-link.is-new-chat-card {
  min-height: 60px;
  margin-top: 6px;
  padding: 0 18px;
  gap: 14px;
  border-radius: 18px;
  background: var(--surface-card);
  font-size: 17px;
}

.sidebar-root.is-phone-page .sidebar-primary-link.is-new-chat-card:active {
  background: var(--surface-hover);
}

.sidebar-root.is-phone-page .is-new-chat-card .sidebar-primary-link-icon {
  width: 24px;
  height: 24px;
  color: var(--text-primary);
}

/* The Chat tab's title: the channel's icon and name, with ▾ for the channels on a phone. */
.channel-title {
  display: inline-flex;
  max-width: 100%;
  align-items: center;
  gap: 7px;
  vertical-align: middle;
}

.channel-title-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.channel-title-chevron {
  width: 15px;
  height: 15px;
  flex: none;
  color: var(--text-tertiary);
}

/* A started task's header line: its state in colour, then how many updates it has. */
.task-header-state {
  max-width: 100%;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 12.5px;
  line-height: 17px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-header-state .is-working { color: var(--status-working); }
.task-header-state .is-ready { color: var(--status-ready); }
.task-header-state .is-attention { color: var(--status-attention); }
.task-header-state .is-danger { color: var(--status-danger); }

/* The Tasks panel's toggle, at the top right of a chat, as in Duet. */
.desktop-tasks-toggle {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.desktop-tasks-toggle svg {
  width: 19px;
  height: 19px;
  stroke-width: 1.75;
}

.desktop-tasks-toggle:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.desktop-tasks-toggle:focus-visible {
  outline: 2px solid var(--focus-ring, var(--accent));
  outline-offset: 2px;
}

.desktop-back {
  display: inline-flex;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.desktop-back svg {
  width: 19px;
  height: 19px;
}

.desktop-back:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* Wide screens: the task's ⋯ is a plain icon button like the chat's header tools. */
.content-header-tools:not(.is-phone) .header-round-button {
  width: 36px;
  height: 36px;
  background: transparent;
  box-shadow: none;
  color: var(--text-secondary);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.content-header-tools:not(.is-phone) .header-round-button:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.content-header-tools:not(.is-phone) .header-round-button :deep(svg) {
  width: 19px;
  height: 19px;
}

/* A new channel's chat before its first message: its icon, name and purpose. */
.channel-intro {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 14vh 24px 0;
  color: var(--text-secondary);
  font-size: 15px;
  text-align: center;
}

.channel-intro-title {
  margin: 4px 0 0;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 26px;
  line-height: 1.2;
}

.channel-intro-text {
  max-width: 360px;
  margin: 0;
  line-height: 1.45;
}

.task-action-error {
  margin: 12px 4px 0;
  color: var(--status-danger);
  font-size: 14px;
}

/* The tab bar under the composer keeps clear of the home indicator, so the composer need not. */
.content-root.has-tab-bar {
  --duet-composer-bottom: 8px;
}

/*
 * Phones: a started task is an iOS page sheet. The page's own backgrounds step aside so the screen
 * it covers (.task-presenting, a still copy) shows above the sheet's rounded top, receded and dimmed.
 */
@media (max-width: 767px) {
  .desktop-layout.has-task-sheet,
  .desktop-layout.has-task-sheet :deep(.desktop-main) {
    background: transparent;
  }

  .content-root.is-task-sheet {
    --phone-header-space: 64px;
    height: calc(100% - var(--sheet-top-gap, calc(env(safe-area-inset-top, 0px) + 10px)));
    margin-top: var(--sheet-top-gap, calc(env(safe-area-inset-top, 0px) + 10px));
    overflow: hidden;
    border-radius: 14px 14px 0 0;
    box-shadow: 0 -1px 0 var(--border-subtle), var(--shadow-float);
    will-change: transform;
  }

  /* Inside the sheet the status bar is above, not over, the header. */
  .content-root.is-task-sheet :deep(.content-header.is-phone) {
    padding-top: 8px;
  }
}

.task-presenting {
  position: fixed;
  z-index: -1;
  inset: 0;
  overflow: hidden;
  background: #000;
}

.task-presenting-screen {
  position: absolute;
  inset: 0;
  display: flex;
  overflow: hidden;
  background: var(--content-bg);
}

.task-presenting-screen > :deep(*) {
  flex: 1;
  min-height: 0;
}

.task-presenting-dim {
  position: absolute;
  inset: 0;
  background: rgb(0 0 0 / 0.32);
  pointer-events: none;
}

.task-chat-empty {
  margin: 8px 0 0;
  text-align: center;
}

.task-action-error.is-page {
  margin: 0 0 10px;
  padding: 10px 14px;
  border-radius: var(--radius-card);
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
}

/*
 * The tab bar steps aside while the keyboard is up, so the composer sits right on it. A plain
 * descendant selector: `:global(…) .x` would compile to the whole layout and hide the composer.
 */
.desktop-layout.is-keyboard-open .phone-tab-bar {
  display: none;
}

/* Phones: the floating ask card's place, as wide as the reply bar under it. */
.chat-pip-place {
  width: 100%;
  max-width: calc(var(--chat-column-width) + 2.5rem);
  margin: 0 auto;
  padding: 0 12px;
}

/* While Jo types, the card steps aside, as it did when it floated: the keyboard leaves little room. */
.desktop-layout.is-keyboard-open .chat-pip-place {
  display: none;
}

</style>
