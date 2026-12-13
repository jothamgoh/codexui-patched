<template>
  <HeaderRoundButton class="account-button" :aria-label="label" :title="label" aria-haspopup="dialog">
    <span v-if="initial" class="account-button-initial" aria-hidden="true">{{ initial }}</span>
    <UserRound v-else :stroke-width="1.75" aria-hidden="true" />
  </HeaderRoundButton>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { UserRound } from '@lucide/vue'
import { useAccountIdentity } from '../../../composables/useProviderHealth'
import HeaderRoundButton from '../chrome/HeaderRoundButton.vue'

/** Claude Duet's round button on the right of the header: Jo's initial, and Settings behind it. */
const { email, initial } = useAccountIdentity()
const label = computed(() => (email.value ? `Settings, signed in as ${email.value}` : 'Settings'))
</script>

<style scoped>
.account-button-initial {
  font-size: 17px;
  font-weight: 600;
  line-height: 1;
}
</style>
