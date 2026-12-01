import { describe, expect, it } from 'vitest';

import type { SalesChannel } from '../../types';
import { matchSalesChannel } from '../appContent';

const channels: SalesChannel[] = [
  {
    id: '13bdc3bc-970e-427e-8aef-a8aa82e03501',
    name: 'Гриша. Альфа',
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'c281c5c9-4054-4746-bf49-096214823ee8',
    name: 'Гриша. Ресо',
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'a5c18024-3590-4604-8829-b7925c3c6bf1',
    name: 'Гриша. Ингосстрах',
    createdAt: '',
    updatedAt: '',
  },
  {
    id: '852b4b23-e04f-40db-99af-6d967534f617',
    name: 'Гриша. Сбер',
    createdAt: '',
    updatedAt: '',
  },
];

describe('matchSalesChannel', () => {
  it('prefers the exact channel over earlier channels sharing a token', () => {
    expect(matchSalesChannel(channels, '  ГРИША. РЕСО  ')?.id).toBe(channels[1].id);
  });

  it.each(['Гриша. Сбер', '  ГРИША. СБЕР  '])(
    'selects the Sber UUID despite earlier Alfa and RESO channels for %s',
    (value) => {
      expect(matchSalesChannel(channels, value)?.id).toBe(channels[3].id);
    },
  );

  it.each(['Гриша. Ренессанс', '  ГРИША. РЕНЕССАНС  '])(
    'selects the exact Renaissance channel over similar channels for %s',
    (value) => {
      const chernyshov = {
        id: 'chernyshov',
        name: 'Чернышов, Ренессанс',
        createdAt: '',
        updatedAt: '',
      };
      const grisha = {
        id: 'grisha-renaissance',
        name: 'Гриша. Ренессанс',
        createdAt: '',
        updatedAt: '',
      };

      expect(matchSalesChannel([channels[1], chernyshov, grisha], value)?.id).toBe(grisha.id);
    },
  );

  it.each(['', '   '])('returns no channel for an empty value %j', (value) => {
    expect(matchSalesChannel(channels, value)).toBeUndefined();
  });

  it('returns no channel for an empty registry or an unmatched value', () => {
    expect(matchSalesChannel([], 'Гриша. Ресо')).toBeUndefined();
    expect(matchSalesChannel(channels, 'Неизвестный')).toBeUndefined();
  });

  it.each([
    ['Ресо', 1],
    ['Гриша.', 0],
    ['Агент Альфа', 0],
    ['Гриша. Альфа / агент', 0],
  ])('preserves fuzzy matching for %s', (value, index) => {
    expect(matchSalesChannel(channels, value)?.id).toBe(channels[index].id);
  });
});
