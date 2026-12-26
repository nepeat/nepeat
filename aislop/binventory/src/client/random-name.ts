const FIRST = `Brave Breezy Bright Calm Cheery Chilly Clever Comfy Cozy Curious Dapper Eager Fancy Festive Frosty Gentle Giddy Glad
  Golden Grumpy Happy Humble Jazzy Jolly Keen Kind Lively Lucky Mellow Merry Mighty Misty Neat Nimble Noble Polite Proud
  Quick Quiet Rosy Rusty Shiny Silly Sleepy Snappy Snowy Speedy Sturdy Sunny Swift Tidy Toasty Wise Witty Zesty Zippy`.split(/\s+/);
const SECOND = `Alpaca Badger Bison Camel Crane Cricket Dolphin Duck Falcon Ferret Finch Fox Frog Gecko Giraffe Goat Goose Hamster
  Hare Hedgehog Heron Kitten Koala Lemur Lion Llama Lynx Magpie Marmot Moose Moth Narwhal Newt Otter Owl Panda Parrot
  Pelican Penguin Pigeon Pony Puffin Quokka Rabbit Raven Robin Salmon Seal Sloth Sparrow Squid Swan Tiger Toad Toucan
  Trout Turtle Walrus Wombat Yak Zebra`.split(/\s+/);

export const RANDOM_NAMES = FIRST.flatMap((first) => SECOND.map((second) => `${first} ${second}`));

/** Two short words that are easy to say and to read on a label, such as "Sleepy Walrus". */
export function randomName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  const free = RANDOM_NAMES.filter((name) => !used.has(name.toLowerCase()));
  const name = free[Math.floor(Math.random() * free.length)];
  if (!name) throw new Error('Every random name is in use.');
  return name;
}
