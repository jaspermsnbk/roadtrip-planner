import { provideOptimus } from '@openng/optimus-ui/config';
import { definePreset } from '@openng/optimus-ui-themes';
import Aura from '@openng/optimus-ui-themes/aura';

/** Aura's default primary (500) is too light for white text under WCAG AA; use 700. */
const preset = definePreset(Aura, {
  semantic: {
    colorScheme: {
      light: {
        primary: {
          color: '{primary.700}',
          contrastColor: '#ffffff',
          hoverColor: '{primary.800}',
          activeColor: '{primary.900}',
        },
      },
    },
  },
});

export function provideTheme() {
  return provideOptimus({
    theme: {
      preset,
      options: {
        // Light only until the whole app, map included, supports dark mode.
        darkModeSelector: '.p-dark',
        cssLayer: { name: 'optimus', order: 'theme, base, optimus, components, utilities' },
      },
    },
  });
}
