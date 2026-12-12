<template>
  <button type="button" class="header-round-button">
    <slot />
  </button>
</template>

<!-- A 40 px round button that floats over the chat on phones, as in Claude Duet's header. -->

<style scoped>
.header-round-button {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  color: var(--text-primary);
  box-shadow: 0 0 0 1px var(--float-border), var(--shadow-float);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  -webkit-tap-highlight-color: transparent;
}

/* A 44 px target around the 40 px circle. */
.header-round-button::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: inherit;
}

.header-round-button:active {
  background: var(--surface-hover);
}

.header-round-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.header-round-button :deep(svg) {
  width: 22px;
  height: 22px;
}
</style>
