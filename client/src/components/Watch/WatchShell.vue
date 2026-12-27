<template>
    <Watch
        v-if="playerStore.is_watching && playerStore.playback_mode !== null"
        :key="playerStore.playback_mode"
        :playback_mode="playerStore.playback_mode"
    />
</template>
<script lang="ts" setup>

import Watch from '@/components/Watch/Watch.vue';
import usePlayerStore from '@/stores/PlayerStore';

const playerStore = usePlayerStore();

</script>
