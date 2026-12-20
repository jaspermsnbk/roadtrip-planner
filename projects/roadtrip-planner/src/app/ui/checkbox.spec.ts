import { TestBed } from '@angular/core/testing';
import { Checkbox } from './checkbox';

describe('Checkbox', () => {
  it('is labelled, and reports and reflects its state', async () => {
    const fixture = TestBed.createComponent(Checkbox);
    fixture.componentRef.setInput('label', 'Museums');
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const box = element.querySelector('input')!;
    expect(box.labels![0].textContent).toContain('Museums');

    box.click();
    expect(fixture.componentInstance.checked()).toBe(true);
    await fixture.whenStable();
    fixture.componentInstance.checked.set(false);
    await fixture.whenStable();
    expect(box.checked).toBe(false);
  });
});
