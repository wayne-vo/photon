/**
 * Quotes about calm and quiet, shown at random when a mail list is empty.
 * Only quotes whose origin is well documented; `source` names the work.
 */
export type QuietQuote = { de: string; en: string; author: string; authorEn?: string; source: { de: string; en: string } };

const s = (de: string, en = de) => ({ de, en });

export const QUIET_QUOTES: QuietQuote[] = [
  { de: "Die größten Ereignisse – das sind nicht unsere lautesten, sondern unsere stillsten Stunden.", en: "The greatest events – they are not our loudest but our stillest hours.", author: "Friedrich Nietzsche", source: s("Also sprach Zarathustra", "Thus Spoke Zarathustra") },
  { de: "Nirgends ist, wer überall ist.", en: "He who is everywhere is nowhere.", author: "Seneca", source: s("Briefe an Lucilius", "Letters to Lucilius") },
  { de: "Nicht die Dinge selbst beunruhigen die Menschen, sondern ihre Urteile über die Dinge.", en: "People are disturbed not by things, but by their judgements about things.", author: "Epiktet", authorEn: "Epictetus", source: s("Handbüchlein der Moral", "Enchiridion") },
  { de: "Reinheit und Stille ist der Welt Richtschnur.", en: "Clarity and stillness set the measure of the world.", author: "Laozi", source: s("Tao te king", "Tao Te Ching") },
  { de: "Rückkehr zur Wurzel heißt Stille.", en: "Returning to the root is called stillness.", author: "Laozi", source: s("Tao te king", "Tao Te Ching") },
  { de: "Die Stille ist des Unruhigen Herr.", en: "Stillness is the master of restlessness.", author: "Laozi", source: s("Tao te king", "Tao Te Ching") },
  { de: "Wer andere kennt, ist klug. Wer sich selber kennt, ist weise.", en: "Knowing others is intelligence; knowing yourself is wisdom.", author: "Laozi", source: s("Tao te king", "Tao Te Ching") },
  { de: "Es ist nicht notwendig, daß Du aus dem Haus gehst. Bleib bei Deinem Tisch und horche.", en: "There is no need for you to leave the house. Stay at your table and listen.", author: "Franz Kafka", source: s("Zürauer Aphorismen", "Zürau Aphorisms") },
  { de: "Das ganze Unglück der Menschen rührt allein daher, dass sie nicht ruhig in einem Zimmer zu bleiben vermögen.", en: "All the unhappiness of men arises from one single fact: that they cannot stay quietly in their own room.", author: "Blaise Pascal", source: s("Pensées") },
  { de: "Ich habe diesen Brief nur deshalb so lang gemacht, weil ich keine Zeit hatte, ihn kürzer zu machen.", en: "I have made this letter longer only because I have not had the time to make it shorter.", author: "Blaise Pascal", source: s("Lettres provinciales") },
  { de: "Nirgendwohin zieht sich der Mensch ruhiger und ungestörter zurück als in seine eigene Seele.", en: "Nowhere can a man find a quieter or more untroubled retreat than in his own soul.", author: "Marc Aurel", authorEn: "Marcus Aurelius", source: s("Selbstbetrachtungen", "Meditations") },
  { de: "Sehr wenig ist nötig, um ein glückliches Leben zu führen.", en: "Very little is needed to make a happy life.", author: "Marc Aurel", authorEn: "Marcus Aurelius", source: s("Selbstbetrachtungen", "Meditations") },
  { de: "Tu wenig, wenn du heiter sein willst.", en: "If you seek tranquillity, do less.", author: "Marc Aurel", authorEn: "Marcus Aurelius", source: s("Selbstbetrachtungen", "Meditations") },
  { de: "Es ist nicht wenig Zeit, die wir haben, sondern viel, die wir nicht nutzen.", en: "It is not that we have a short time to live, but that we waste a lot of it.", author: "Seneca", source: s("Von der Kürze des Lebens", "On the Shortness of Life") },
  { de: "Du musst deine Seele ändern, nicht den Himmel.", en: "You need a change of soul rather than a change of sky.", author: "Seneca", source: s("Briefe an Lucilius", "Letters to Lucilius") },
  { de: "Nimm dich dir selbst zurück.", en: "Claim yourself for yourself.", author: "Seneca", source: s("Briefe an Lucilius", "Letters to Lucilius") },
  { de: "Man muss dem Geist Erholung gönnen.", en: "The mind must be given rest.", author: "Seneca", source: s("Von der Ruhe der Seele", "On Tranquillity of Mind") },
  { de: "Verlange nicht, dass das, was geschieht, so geschieht, wie du es willst, sondern wünsche, dass es so geschieht, wie es geschieht.", en: "Do not demand that things happen as you wish, but wish that they happen as they do happen.", author: "Epiktet", authorEn: "Epictetus", source: s("Handbüchlein der Moral", "Enchiridion") },
  { de: "Über allen Gipfeln ist Ruh.", en: "Over all the hilltops is peace.", author: "Johann Wolfgang von Goethe", source: s("Wandrers Nachtlied", "Wanderer's Night Song") },
  { de: "Verweile doch! du bist so schön!", en: "Linger a while! You are so fair!", author: "Johann Wolfgang von Goethe", source: s("Faust") },
  { de: "Einfachheit, Einfachheit, Einfachheit!", en: "Simplicity, simplicity, simplicity!", author: "Henry David Thoreau", source: s("Walden") },
  { de: "Ich ging in die Wälder, weil ich wohlüberlegt leben wollte.", en: "I went to the woods because I wished to live deliberately.", author: "Henry David Thoreau", source: s("Walden") },
  { de: "Die Zeit ist nur der Fluss, in dem ich fischen gehe.", en: "Time is but the stream I go a-fishing in.", author: "Henry David Thoreau", source: s("Walden") },
  { de: "Geduld ist alles.", en: "Patience is everything.", author: "Rainer Maria Rilke", source: s("Briefe an einen jungen Dichter", "Letters to a Young Poet") },
  { de: "Haben Sie Geduld gegen alles Ungelöste in Ihrem Herzen.", en: "Be patient toward all that is unsolved in your heart.", author: "Rainer Maria Rilke", source: s("Briefe an einen jungen Dichter", "Letters to a Young Poet") },
  { de: "Es war, als hätt der Himmel die Erde still geküsst.", en: "It was as though the sky had quietly kissed the earth.", author: "Joseph von Eichendorff", source: s("Mondnacht", "Moonlit Night") },
  { de: "Der Wald steht schwarz und schweiget.", en: "The woods stand black and silent.", author: "Matthias Claudius", source: s("Abendlied", "Evening Song") },
  { de: "Musik wird störend oft empfunden, dieweil sie mit Geräusch verbunden.", en: "Music is often felt to be a nuisance, since it comes with noise.", author: "Wilhelm Busch", source: s("Dideldum!") },
  { de: "Besser als tausend leere Worte ist ein Wort, das Frieden bringt.", en: "Better than a thousand hollow words is one word that brings peace.", author: "Buddha", source: s("Dhammapada") },
  { de: "Das Leben kann nur rückwärts verstanden, muss aber vorwärts gelebt werden.", en: "Life can only be understood backwards, but it must be lived forwards.", author: "Søren Kierkegaard", source: s("Tagebücher", "Journals") },
];

/** A random quote, avoiding the one shown last (kept per tab). */
export function randomQuietQuote(): QuietQuote {
  let last = -1;
  try { last = Number(sessionStorage.getItem("photon.quote.last") ?? -1); } catch { /* no storage */ }
  let i = Math.floor(Math.random() * QUIET_QUOTES.length);
  if (i === last) i = (i + 1) % QUIET_QUOTES.length;
  try { sessionStorage.setItem("photon.quote.last", String(i)); } catch { /* no storage */ }
  return QUIET_QUOTES[i];
}
