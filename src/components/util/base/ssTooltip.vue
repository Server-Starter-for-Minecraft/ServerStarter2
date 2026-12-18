<script setup lang="ts">
type Anchor =
  | 'top left'
  | 'top middle'
  | 'top right'
  | 'top start'
  | 'top end'
  | 'center left'
  | 'center middle'
  | 'center right'
  | 'center start'
  | 'center end'
  | 'bottom left'
  | 'bottom middle'
  | 'bottom right'
  | 'bottom start'
  | 'bottom end';

type Self =
  | 'top left'
  | 'top middle'
  | 'top right'
  | 'top start'
  | 'top end'
  | 'center left'
  | 'center middle'
  | 'center right'
  | 'center start'
  | 'center end'
  | 'bottom left'
  | 'bottom middle'
  | 'bottom right'
  | 'bottom start'
  | 'bottom end';

interface Prop {
  name: string;
  anchor?: Anchor;
  self?: Self;
  offset?: [number, number];
  fontSize?: string;
  maxWidth?: string;
}
defineProps<Prop>();
</script>

<template>
  <q-tooltip
    :anchor="anchor"
    :self="self"
    :delay="500"
    :offset="offset"
    class="bg-transparent"
  >
    <div
      class="q-pa-xs"
      :style="{
        width: maxWidth,
        color: $q.dark.isActive ? 'white' : 'black',
        'background-color': $q.dark.isActive ? 'var(--q-dark)' : 'white',
        border: `1.5px solid grey`,
        'font-size': fontSize ?? '.7rem',
      }"
      style="word-break: break-word; border-radius: 5px; white-space: pre-line"
    >
      {{ name }}
    </div>
  </q-tooltip>
</template>
