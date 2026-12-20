import { booleanAttribute, Component, input, output } from '@angular/core';
import { Button as OptimusButton } from '@openng/optimus-ui/button';

/** Wraps the Optimus button so features never import the library directly. */
@Component({
  selector: 'app-button',
  imports: [OptimusButton],
  template: `
    <p-button
      [type]="type()"
      [label]="label()"
      [ariaLabel]="ariaLabel()"
      [disabled]="disabled()"
      [severity]="variant() === 'primary' ? 'primary' : 'secondary'"
      [outlined]="variant() === 'secondary'"
      (onClick)="pressed.emit($event)"
    />
  `,
})
export class Button {
  readonly label = input.required<string>();
  /** Accessible name when the visible label is not enough, e.g. "Remove Moab". */
  readonly ariaLabel = input<string>();
  readonly type = input<'button' | 'submit'>('button');
  readonly variant = input<'primary' | 'secondary'>('primary');
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly pressed = output<MouseEvent>();
}
