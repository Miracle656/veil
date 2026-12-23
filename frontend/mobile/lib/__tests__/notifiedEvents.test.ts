import { movementOfEvent, rememberNotifiedEvent } from '../notifiedEvents';

it('gives back the movement a notification was about', () => {
  rememberNotifiedEvent('w-1', 'movement-1');

  expect(movementOfEvent('w-1')).toBe('movement-1');
  expect(movementOfEvent('w-2')).toBeUndefined();
});

it('keeps the newest hundred', () => {
  for (let i = 0; i < 101; i++) rememberNotifiedEvent(`event-${i}`, `movement-${i}`);

  expect(movementOfEvent('event-0')).toBeUndefined();
  expect(movementOfEvent('event-1')).toBe('movement-1');
  expect(movementOfEvent('event-100')).toBe('movement-100');
});
