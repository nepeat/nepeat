const words = (text: string) => text.trim().split(/\s+/);

// Read a new word together with the whole other list. A name must not sound like what is in the bin, so nothing here is
// something that people keep at home. About one name in ten has a swear word. Slurs and anything sexual or cruel stay out.

const FIRST = [
  // Moods
  ...words(`Amused Bashful Blissful Bouncy Bubbly Carefree Cheery Chirpy Cranky Curious Dizzy Dramatic Dreamy Drowsy
    Eager Festive Giddy Glad Gloomy Goofy Grateful Grumpy Happy Hopeful Jaunty Jolly Joyful Keen Loopy Mellow Merry
    Moody Nervous Peaceful Playful Proud Puzzled Quirky Relaxed Restless Serene Silly Sleepy Smug Thrilled Timid
    Tranquil Upbeat Wistful Zany`),
  // Manners
  ...words(`Agile Bold Bookish Brave Brisk Busy Calm Cautious Chaotic Charming Chatty Classy Clever Clumsy Cordial
    Cryptic Cursed Dainty Dapper Daring Diligent Elegant Famous Fancy Fearless Feral Friendly Generous Gentle Gracious
    Groovy Heroic Honest Humble Intrepid Jazzy Kind Lively Loyal Lucky Magical Majestic Mighty Modest Mystic Neat
    Nifty Nimble Noble Patient Poetic Polite Posh Punctual Quick Quiet Regal Rowdy Snappy Sneaky Speedy Spiffy
    Splendid Stubborn Studious Sturdy Stylish Swift Tidy Valiant Wild Wise Witty Zesty Zippy`),
  // What it is doing
  ...words('Dancing Flying Giggling Juggling Leaping Napping Roaming Singing Smiling Snoring Waltzing Yawning'),
  // Colours
  ...words(`Azure Bright Cobalt Colorful Coral Crimson Emerald Gilded Golden Indigo Lavender Lilac Magenta Pastel
    Peachy Pearly Plaid Purple Rosy Saffron Speckled Striped Teal`),
  // Textures
  ...words(`Comfy Cozy Curly Fleecy Fluffy Ruffled Rusty Scruffy Shiny Smooth Sparkly Spiky Tufted Velvety Wavy Wobbly
    Woolly`),
  // Weather
  ...words(`Arctic Balmy Blustery Breezy Chilly Cosmic Foggy Frosty Hazy Icy Lunar Misty Polar Rainy Snowy Starry
    Stormy Summery Sunny Toasty Tropical Windy Wintry`),
  // Swear words
  ...words('Badass Batshit Crappy Damn Effing Fucking Goddamn Kickass Pissed Shitty Sweary'),
];

const SECOND = [
  // Animals on land
  ...words(`Aardvark Alpaca Antelope Badger Bison Bobcat Buffalo Bunny Camel Capybara Caribou Cheetah Chipmunk Corgi
    Coyote Dingo Dormouse Echidna Elephant Elk Fennec Ferret Fox Gazelle Giraffe Goat Gopher Hamster Hare Hedgehog
    Hippo Hyena Jaguar Kangaroo Kitten Koala Lemming Lemur Leopard Lion Llama Lynx Marmot Meerkat Mongoose Moose
    Ocelot Okapi Panda Pangolin Panther Platypus Pony Poodle Possum Puppy Quokka Rabbit Raccoon Rhino Serval Sloth
    Squirrel Tabby Tiger Wallaby Weasel Wolf Wombat Yak Zebra`),
  // Birds
  ...words(`Canary Condor Crane Dove Duck Eagle Emu Falcon Finch Flamingo Goose Hawk Heron Ibis Kestrel Kiwi Macaw
    Magpie Osprey Ostrich Owl Parrot Peacock Pelican Penguin Pigeon Puffin Raven Robin Rooster Skylark Sparrow Stork
    Swan Toucan Wren`),
  // Small animals and reptiles
  ...words(`Beetle Cicada Cricket Firefly Frog Gecko Honeybee Iguana Ladybug Mantis Moth Newt Snail Spider Tadpole
    Toad Tortoise Turtle`),
  // Animals in the sea and in rivers
  ...words(`Barnacle Beluga Crab Dolphin Flounder Halibut Lobster Manatee Marlin Minnow Narwhal Nautilus Octopus Orca
    Otter Plankton Prawn Salmon Seahorse Seal Shark Squid Stingray Trout Urchin Walrus Whale`),
  // Extinct animals
  ...words('Ammonite Dinosaur Dodo Mammoth Raptor'),
  // Mythical creatures
  ...words(`Banshee Basilisk Bigfoot Catboy Catgirl Centaur Cyclops Dragon Gargoyle Genie Ghost Goblin Golem Gremlin
    Griffin Hydra Kraken Mermaid Minotaur Nessie Pegasus Phoenix Pixie Tanuki Titan Unicorn Vampire Werewolf Wizard
    Yeti`),
  // In the sky
  ...words(`Asteroid Aurora Cloud Comet Eclipse Jupiter Meteor Monsoon Moonbeam Nebula Neptune Orion Planet Pluto
    Pulsar Rainbow Saturn Sunset Thunder Tornado Twilight`),
  // Snacks
  ...words(`Bagel Baklava Burger Burrito Calzone Cannoli Chowder Churro Cobbler Crouton Crumble Cupcake Custard
    Dumpling Eclair Falafel Flapjack Fritter Gelato Gumbo Gumdrop Mochi Nacho Nugget Pancake Panini Pavlova Pierogi
    Pizza Pudding Risotto Samosa Sandwich Strudel Sushi Tamale Tempura Tiramisu Tofu Truffle Turnip Waffle`),
  // Swear words
  ...words('Bastard Bullshit Crapola Dammit Dipshit Fuckery Hell Jackass Shitbird Shithead Shitshow Smartass Turd'),
];

export const RANDOM_NAMES = FIRST.flatMap((first) => SECOND.map((second) => `${first} ${second}`));

/**
 * Two short words that are easy to say and to read on a label, such as "Sleepy Walrus". Several shelves that were added
 * at once have a number after them, so "Sleepy Walrus 2" takes that name too.
 */
export function randomName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().replace(/\s+\d+$/, '').toLowerCase()));
  const free = RANDOM_NAMES.filter((name) => !used.has(name.toLowerCase()));
  const name = free[Math.floor(Math.random() * free.length)];
  if (!name) throw new Error('Every random name is in use.');
  return name;
}
