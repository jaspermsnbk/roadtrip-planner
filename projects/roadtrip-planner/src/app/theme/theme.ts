import { provideOptimus } from '@openng/optimus-ui/config';
import { definePreset } from '@openng/optimus-ui-themes';
import base from '@openng/optimus-ui-themes/aura/base';
import button from '@openng/optimus-ui-themes/aura/button';
import inputtext from '@openng/optimus-ui-themes/aura/inputtext';
import textarea from '@openng/optimus-ui-themes/aura/textarea';

/**
 * Only the components in use: all of Aura costs about 80 kB of the initial bundle. A `ui/`
 * wrapper for another Optimus component must add its theme here, or it renders unstyled.
 */
const Aura = { ...base, components: { button, inputtext, textarea } };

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
