// Vue で <textarea> 1 つ。テンプレートの実行時コンパイラを避けて render 関数で書く。
import { createApp, defineComponent, h, onMounted, ref } from 'vue';
import { INITIAL_TEXT, signalReady } from '../ready';

const App = defineComponent({
  setup() {
    const el = ref<HTMLTextAreaElement | null>(null);
    const text = ref(INITIAL_TEXT);
    onMounted(() => {
      el.value?.focus();
      signalReady();
    });
    return () =>
      h('textarea', {
        ref: el,
        value: text.value,
        onInput: (e: Event) => {
          text.value = (e.target as HTMLTextAreaElement).value;
        },
      });
  },
});

export function mount(root: HTMLElement): void {
  createApp(App).mount(root);
}
