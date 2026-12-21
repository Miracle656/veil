import { MORE_ACTIONS } from '../MoreActionsSheet';

describe('MoreActionsSheet actions', () => {
  it('offers History, opening the full transaction list', () => {
    const history = MORE_ACTIONS.find((action) => action.key === 'history');
    expect(history).toBeDefined();
    expect(history?.label).toBe('History');
    expect(history?.route).toBe('/transactions');
    expect(history?.hint.length).toBeGreaterThan(0);
    expect(typeof history?.Icon).toBe('function');
  });

  it('gives every action a clear label and a one-line hint', () => {
    MORE_ACTIONS.forEach((action) => {
      expect(action.label.length).toBeGreaterThan(0);
      expect(action.hint.length).toBeGreaterThan(0);
      expect(typeof action.Icon).toBe('function');
    });
  });
});
