<template>
    <!-- プレイヤー本体とライフサイクルは App.vue 直下の WatchShell と PlaybackSessionController が所有する -->
    <div class="watch-route-placeholder" aria-hidden="true"></div>
</template>
<script lang="ts">

import { defineComponent } from 'vue';

export default defineComponent({
    name: 'Video-Watch',
});

</script>
<style lang="scss" scoped>
.watch-route-placeholder {
    width: 100%;
    height: 100vh;
    height: 100dvh;
    background: rgb(var(--v-theme-black));
}
</style>
