import { useMemo, useState } from 'react';
import {
  Anchor, Atom, Award, Axe, Baby, Ban, Biohazard, Bird, Bomb, Bone, BookOpen, Brain, Castle, Cat, Church, CircleHelp, Clover, Coins,
  Cross, Crosshair, Crown, Dices, Dog, Drama, Droplet, Droplets, Ear, Eye, EyeOff, Feather, Fingerprint, Flag, FlaskConical, Flame,
  Flower2, Footprints, Gavel, Gem, Ghost, Glasses, Hammer, HandMetal, Handshake, Heart, HeartCrack, HeartHandshake, HeartPulse,
  Hourglass, Infinity as InfinityIcon, Key, Landmark, Leaf, Link, Lock, Medal, Moon, Mountain, Music, Orbit, Pill, Puzzle, Rat, Scale,
  Scroll, ScrollText, Shield, ShieldOff, Ship, Shovel, Skull, Snowflake, Spade, Sparkles, Star, Sun, Sword, Swords, Syringe, Target,
  Tent, TreePine, TriangleAlert, Trophy, Unlink, UserX, Users, VenetianMask, WandSparkles, Wine, Zap, type LucideIcon,
} from 'lucide-react';

/** Значок: id хранится в данных, имя — подсказка и поиск, group — раздел в окне выбора */
type Badge = { id: string; Icon: LucideIcon; name: string; group: string; keys?: string };

/** Набор значков из Lucide (лицензия ISC). id менять нельзя — они сохранены в схемах. */
export const BADGES: Badge[] = [
  // Положение
  { id: 'crown', Icon: Crown, name: 'Корона', group: 'Положение', keys: 'вожак лидер король глава правитель' },
  { id: 'medal', Icon: Medal, name: 'Медаль', group: 'Положение', keys: 'заслуги ветеран' },
  { id: 'award', Icon: Award, name: 'Знак отличия', group: 'Положение', keys: 'награда приближенный' },
  { id: 'star', Icon: Star, name: 'Звезда', group: 'Положение', keys: 'избранный главный важный' },
  { id: 'trophy', Icon: Trophy, name: 'Кубок', group: 'Положение', keys: 'победа чемпион' },
  { id: 'shield', Icon: Shield, name: 'Щит', group: 'Положение', keys: 'страж охрана защитник телохранитель' },
  { id: 'landmark', Icon: Landmark, name: 'Власть', group: 'Положение', keys: 'государство совет дворец' },
  { id: 'castle', Icon: Castle, name: 'Крепость', group: 'Положение', keys: 'замок владение лорд' },
  { id: 'church', Icon: Church, name: 'Храм', group: 'Положение', keys: 'жрец церковь вера' },
  { id: 'gavel', Icon: Gavel, name: 'Молоток судьи', group: 'Положение', keys: 'закон суд' },
  { id: 'scale', Icon: Scale, name: 'Весы', group: 'Положение', keys: 'правосудие баланс' },
  { id: 'users', Icon: Users, name: 'Свита', group: 'Положение', keys: 'группа приближенные' },
  { id: 'user-x', Icon: UserX, name: 'Изгнанник', group: 'Положение', keys: 'изгнан исключён отступник' },
  { id: 'flag', Icon: Flag, name: 'Флаг', group: 'Положение', keys: 'знамя отряд' },
  { id: 'coins', Icon: Coins, name: 'Монеты', group: 'Положение', keys: 'богатый торговец деньги' },
  { id: 'gem', Icon: Gem, name: 'Самоцвет', group: 'Положение', keys: 'драгоценность ценный' },
  // Судьба
  { id: 'skull', Icon: Skull, name: 'Череп', group: 'Судьба', keys: 'умер мёртв смерть погиб' },
  { id: 'ghost', Icon: Ghost, name: 'Призрак', group: 'Судьба', keys: 'дух умер вернулся' },
  { id: 'bone', Icon: Bone, name: 'Кость', group: 'Судьба', keys: 'останки смерть' },
  { id: 'cross', Icon: Cross, name: 'Крест', group: 'Судьба', keys: 'погиб похоронен вера' },
  { id: 'shovel', Icon: Shovel, name: 'Лопата', group: 'Судьба', keys: 'могила похоронен' },
  { id: 'hourglass', Icon: Hourglass, name: 'Песочные часы', group: 'Судьба', keys: 'умрёт время скоро обречён' },
  { id: 'heart-pulse', Icon: HeartPulse, name: 'Пульс', group: 'Судьба', keys: 'жив выжил' },
  { id: 'infinity', Icon: InfinityIcon, name: 'Бесконечность', group: 'Судьба', keys: 'бессмертный вечный' },
  { id: 'baby', Icon: Baby, name: 'Младенец', group: 'Судьба', keys: 'рождение ребёнок родится' },
  { id: 'pill', Icon: Pill, name: 'Лекарство', group: 'Судьба', keys: 'болен болезнь' },
  { id: 'syringe', Icon: Syringe, name: 'Шприц', group: 'Судьба', keys: 'яд отравлен лечение' },
  { id: 'biohazard', Icon: Biohazard, name: 'Заражение', group: 'Судьба', keys: 'чума проклятие болезнь' },
  { id: 'dices', Icon: Dices, name: 'Кости', group: 'Судьба', keys: 'случай удача неизвестно' },
  { id: 'help', Icon: CircleHelp, name: 'Вопрос', group: 'Судьба', keys: 'неизвестно не решено' },
  { id: 'alert', Icon: TriangleAlert, name: 'Опасность', group: 'Судьба', keys: 'угроза внимание' },
  // Чувства и связи
  { id: 'heart', Icon: Heart, name: 'Сердце', group: 'Чувства', keys: 'любовь влюблён' },
  { id: 'heart-crack', Icon: HeartCrack, name: 'Разбитое сердце', group: 'Чувства', keys: 'расставание горе' },
  { id: 'heart-handshake', Icon: HeartHandshake, name: 'Забота', group: 'Чувства', keys: 'поддержка друг' },
  { id: 'handshake', Icon: Handshake, name: 'Союз', group: 'Чувства', keys: 'сделка договор' },
  { id: 'link', Icon: Link, name: 'Связь', group: 'Чувства', keys: 'связан клятва' },
  { id: 'unlink', Icon: Unlink, name: 'Разрыв', group: 'Чувства', keys: 'порвал предал' },
  { id: 'wine', Icon: Wine, name: 'Бокал', group: 'Чувства', keys: 'пьяница праздник' },
  { id: 'music', Icon: Music, name: 'Музыка', group: 'Чувства', keys: 'бард музыкант' },
  // Тайны
  { id: 'mask', Icon: VenetianMask, name: 'Маска', group: 'Тайны', keys: 'шпион двойной агент тайна инкогнито' },
  { id: 'drama', Icon: Drama, name: 'Две маски', group: 'Тайны', keys: 'двуличный актёр притворщик' },
  { id: 'eye', Icon: Eye, name: 'Глаз', group: 'Тайны', keys: 'следит наблюдатель провидец' },
  { id: 'eye-off', Icon: EyeOff, name: 'Скрыто', group: 'Тайны', keys: 'тайна невидимый скрывается' },
  { id: 'lock', Icon: Lock, name: 'Замок', group: 'Тайны', keys: 'секрет заперт пленник' },
  { id: 'key', Icon: Key, name: 'Ключ', group: 'Тайны', keys: 'разгадка доступ хранитель' },
  { id: 'fingerprint', Icon: Fingerprint, name: 'Отпечаток', group: 'Тайны', keys: 'улика подозреваемый' },
  { id: 'ear', Icon: Ear, name: 'Ухо', group: 'Тайны', keys: 'подслушивает информатор' },
  { id: 'scroll', Icon: Scroll, name: 'Свиток', group: 'Тайны', keys: 'знание пророчество' },
  { id: 'scroll-text', Icon: ScrollText, name: 'Письмо', group: 'Тайны', keys: 'документ договор' },
  { id: 'book', Icon: BookOpen, name: 'Книга', group: 'Тайны', keys: 'учёный знание' },
  { id: 'puzzle', Icon: Puzzle, name: 'Загадка', group: 'Тайны', keys: 'головоломка' },
  // Бой и сила
  { id: 'sword', Icon: Sword, name: 'Меч', group: 'Бой', keys: 'воин рыцарь' },
  { id: 'swords', Icon: Swords, name: 'Скрещённые мечи', group: 'Бой', keys: 'враг война дуэль' },
  { id: 'axe', Icon: Axe, name: 'Топор', group: 'Бой', keys: 'палач варвар' },
  { id: 'hammer', Icon: Hammer, name: 'Молот', group: 'Бой', keys: 'кузнец мастер' },
  { id: 'crosshair', Icon: Crosshair, name: 'Прицел', group: 'Бой', keys: 'цель охотник убийца' },
  { id: 'target', Icon: Target, name: 'Мишень', group: 'Бой', keys: 'жертва цель охота' },
  { id: 'bomb', Icon: Bomb, name: 'Бомба', group: 'Бой', keys: 'угроза диверсант' },
  { id: 'shield-off', Icon: ShieldOff, name: 'Без защиты', group: 'Бой', keys: 'уязвим беззащитный' },
  { id: 'hand-metal', Icon: HandMetal, name: 'Бунтарь', group: 'Бой', keys: 'мятеж протест' },
  // Магия
  { id: 'wand', Icon: WandSparkles, name: 'Волшебная палочка', group: 'Магия', keys: 'маг волшебник колдун' },
  { id: 'sparkles', Icon: Sparkles, name: 'Искры', group: 'Магия', keys: 'магия дар благословение' },
  { id: 'flame', Icon: Flame, name: 'Пламя', group: 'Магия', keys: 'огонь ярость' },
  { id: 'zap', Icon: Zap, name: 'Молния', group: 'Магия', keys: 'сила энергия' },
  { id: 'flask', Icon: FlaskConical, name: 'Зелье', group: 'Магия', keys: 'алхимик яд' },
  { id: 'moon', Icon: Moon, name: 'Луна', group: 'Магия', keys: 'ночь оборотень' },
  { id: 'sun', Icon: Sun, name: 'Солнце', group: 'Магия', keys: 'день свет' },
  { id: 'orbit', Icon: Orbit, name: 'Орбита', group: 'Магия', keys: 'космос иной мир' },
  { id: 'atom', Icon: Atom, name: 'Атом', group: 'Магия', keys: 'наука учёный' },
  { id: 'droplet', Icon: Droplet, name: 'Капля', group: 'Магия', keys: 'кровь вода' },
  { id: 'droplets', Icon: Droplets, name: 'Капли', group: 'Магия', keys: 'кровь родство дождь' },
  { id: 'snowflake', Icon: Snowflake, name: 'Снежинка', group: 'Магия', keys: 'лёд холод' },
  // Природа и прочее
  { id: 'leaf', Icon: Leaf, name: 'Лист', group: 'Природа', keys: 'друид природа' },
  { id: 'tree', Icon: TreePine, name: 'Ель', group: 'Природа', keys: 'лес' },
  { id: 'flower', Icon: Flower2, name: 'Цветок', group: 'Природа', keys: 'нежность' },
  { id: 'clover', Icon: Clover, name: 'Клевер', group: 'Природа', keys: 'удача' },
  { id: 'mountain', Icon: Mountain, name: 'Гора', group: 'Природа', keys: 'горец' },
  { id: 'bird', Icon: Bird, name: 'Птица', group: 'Природа', keys: 'вестник ворон' },
  { id: 'cat', Icon: Cat, name: 'Кошка', group: 'Природа', keys: 'фамильяр' },
  { id: 'dog', Icon: Dog, name: 'Собака', group: 'Природа', keys: 'верный пёс' },
  { id: 'rat', Icon: Rat, name: 'Крыса', group: 'Природа', keys: 'предатель доносчик' },
  { id: 'feather', Icon: Feather, name: 'Перо', group: 'Природа', keys: 'писатель летописец' },
  { id: 'footprints', Icon: Footprints, name: 'Следы', group: 'Природа', keys: 'странник следопыт' },
  { id: 'tent', Icon: Tent, name: 'Шатёр', group: 'Природа', keys: 'кочевник бродяга' },
  { id: 'ship', Icon: Ship, name: 'Корабль', group: 'Природа', keys: 'моряк пират' },
  { id: 'anchor', Icon: Anchor, name: 'Якорь', group: 'Природа', keys: 'моряк порт' },
  { id: 'spade', Icon: Spade, name: 'Пики', group: 'Природа', keys: 'игрок карты' },
  { id: 'glasses', Icon: Glasses, name: 'Очки', group: 'Природа', keys: 'учёный' },
  { id: 'brain', Icon: Brain, name: 'Мозг', group: 'Природа', keys: 'гений стратег' },
  { id: 'ban', Icon: Ban, name: 'Запрет', group: 'Природа', keys: 'нельзя вне закона' },
];

const byId = new Map(BADGES.map((b) => [b.id, b]));
export const badgeById = (id: string) => byId.get(id);

/** Значок по id; неизвестный id (например, из будущей версии) — знак вопроса */
export function BadgeIcon({ id, size = 13, color }: { id: string; size?: number; color?: string }) {
  const b = byId.get(id);
  const I = b?.Icon ?? CircleHelp;
  return <I size={size} strokeWidth={2} color={color || 'currentColor'} aria-label={b?.name ?? id} />;
}

/** Окно выбора значка: поиск по названию и смыслу («вожак», «умер»), разделы */
export function BadgePicker({ exclude = [], onPick, onClose }: { exclude?: string[]; onPick: (id: string) => void; onClose?: () => void }) {
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const list = useMemo(
    () => BADGES.filter((b) => !exclude.includes(b.id) && (!query || `${b.name} ${b.keys ?? ''} ${b.id}`.toLowerCase().includes(query))),
    [exclude, query],
  );
  const groups = [...new Set(list.map((b) => b.group))];
  return (
    <div className="badge-picker">
      {/* на телефоне не открываем клавиатуру сразу — она закрыла бы сетку значков */}
      <input autoFocus={!window.matchMedia("(hover: none)").matches} placeholder="Поиск: корона, умер, шпион…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose?.(); if (e.key === 'Enter' && list[0]) onPick(list[0].id); }} />
      <div className="badge-picker-list">
        {groups.map((g) => (
          <div key={g}>
            <div className="badge-picker-group">{g}</div>
            <div className="badge-grid">
              {list.filter((b) => b.group === g).map((b) => (
                <button key={b.id} type="button" className="badge-cell" title={b.name} onClick={() => onPick(b.id)}>
                  <b.Icon size={18} strokeWidth={1.8} />
                </button>
              ))}
            </div>
          </div>
        ))}
        {list.length === 0 && <p className="muted small">Ничего не найдено</p>}
      </div>
    </div>
  );
}
