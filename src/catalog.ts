export interface LocalProduct {
  id: number;
  product_name: string;
  brand: string;
  category: string;
  common_allergens: string[];
}

export interface RecipeIngredient {
  name: string;
  qty?: string;
  quantity?: string;
  notes?: string;
}

export interface RecipeStep {
  step_number?: number;
  instruction?: string;
  duration_minutes?: number;
  tips?: string;
}

export interface RecipeRecord {
  id: number;
  family_id: string | null;
  source_person: string;
  recipe_name: string;
  title: string;
  name: string;
  description: string;
  category: string;
  occasion: string;
  ingredients: RecipeIngredient[];
  steps: (string | RecipeStep)[];
  cooking_time_minutes: number;
  cook_time: number;
  serves: number;
  tips: string | string[];
  tips_list: string[];
  difficulty: string;
  image_url: string;
  created_at: string;
}

export const BENCHMARK_PRICES: Record<string, [number, string]> = {
  milk: [32.0, 'pack'],
  'amul milk': [32.0, 'pack'],
  'toned milk': [30.0, 'pack'],
  curd: [35.0, 'pack'],
  dahi: [35.0, 'pack'],
  bread: [45.0, 'pack'],
  'white bread': [45.0, 'pack'],
  'brown bread': [55.0, 'pack'],
  egg: [7.5, 'pcs'],
  eggs: [45.0, 'pack'],
  tomato: [35.0, 'kg'],
  tomatoes: [35.0, 'kg'],
  onion: [30.0, 'kg'],
  onions: [30.0, 'kg'],
  potato: [25.0, 'kg'],
  potatoes: [25.0, 'kg'],
  rice: [60.0, 'kg'],
  'basmati rice': [110.0, 'kg'],
  'toor dal': [140.0, 'kg'],
  'moong dal': [130.0, 'kg'],
  dal: [135.0, 'kg'],
  paneer: [90.0, 'pack'],
  butter: [58.0, 'pack'],
  ghee: [340.0, 'pack'],
  atta: [52.0, 'kg'],
  'wheat flour': [52.0, 'kg'],
  maggi: [14.0, 'pack'],
  noodles: [14.0, 'pack'],
  tea: [140.0, 'pack'],
  chai: [140.0, 'pack'],
  coffee: [120.0, 'pack'],
  sugar: [44.0, 'kg'],
  salt: [28.0, 'pack'],
  oil: [140.0, 'L'],
  'mustard oil': [150.0, 'L'],
  'sunflower oil': [135.0, 'L'],
  apple: [160.0, 'kg'],
  banana: [50.0, 'dozen'],
  ginger: [120.0, 'kg'],
  garlic: [180.0, 'kg'],
  coriander: [15.0, 'bunch'],
  'green chilli': [60.0, 'kg'],
  biscuits: [20.0, 'pack'],
  'parle-g': [10.0, 'pack'],
  'good day': [30.0, 'pack'],
  cheese: [125.0, 'pack'],
};

const RAW_LOCAL_PRODUCTS: [string, string, string, string[]][] = [
  ['Complan Nutrition', 'Complan', 'Beverages', ['milk', 'soy']],
  ['Complan Chocolate', 'Complan', 'Beverages', ['milk', 'soy']],
  ['Complan Kesar Badam', 'Complan', 'Beverages', ['milk', 'tree nuts', 'soy']],
  ['Complan Creamy Classic', 'Complan', 'Beverages', ['milk', 'peanuts', 'soy']],
  ['Horlicks Classic', 'Horlicks', 'Beverages', ['milk', 'gluten']],
  ['Horlicks Chocolate', 'Horlicks', 'Beverages', ['milk', 'gluten']],
  ['Horlicks Women', 'Horlicks', 'Beverages', ['milk', 'gluten']],
  ["Horlicks Mother's", 'Horlicks', 'Beverages', ['milk', 'gluten']],
  ['Horlicks Junior', 'Horlicks', 'Beverages', ['milk', 'gluten']],
  ['Bournvita', 'Cadbury', 'Beverages', ['milk', 'gluten', 'soy']],
  ['Bournvita 5 Star', 'Cadbury', 'Beverages', ['milk', 'gluten', 'soy']],
  ['Bournvita Lil Champs', 'Cadbury', 'Beverages', ['milk', 'gluten', 'soy']],
  ['Boost Health Drink', 'Boost', 'Beverages', ['milk', 'gluten']],
  ['Milo Energy Drink', 'Nestle', 'Beverages', ['milk', 'gluten', 'soy']],
  ['Maggi 2-Minute Masala Noodles', 'Maggi', 'Noodles', ['gluten', 'soy']],
  ['Maggi Special Masala Noodles', 'Maggi', 'Noodles', ['gluten', 'soy']],
  ['Maggi Chicken Noodles', 'Maggi', 'Noodles', ['gluten', 'egg', 'soy']],
  ['Maggi Atta Noodles', 'Maggi', 'Noodles', ['gluten', 'soy']],
  ['Maggi Oats Noodles', 'Maggi', 'Noodles', ['gluten', 'soy']],
  ['Yippee Magic Masala Noodles', 'Sunfeast', 'Noodles', ['gluten', 'soy']],
  ['Yippee Mood Masala', 'Sunfeast', 'Noodles', ['gluten', 'soy']],
  ['Top Ramen Curry Veg Noodles', 'Nissin', 'Noodles', ['gluten', 'soy']],
  ['Top Ramen Fiery Chilli', 'Nissin', 'Noodles', ['gluten', 'soy']],
  ['Knorr Soupy Noodles Mast Masala', 'Knorr', 'Noodles', ['gluten', 'soy']],
  ["Ching's Secret Schezwan Instant Noodles", "Ching's Secret", 'Noodles', ['gluten', 'soy']],
  ["Ching's Secret Hot Garlic Noodles", "Ching's Secret", 'Noodles', ['gluten', 'soy']],
  ['Amul Milk (Toned)', 'Amul', 'Dairy', ['milk']],
  ['Amul Milk (Full Cream)', 'Amul', 'Dairy', ['milk']],
  ['Amul Milk (Double Toned)', 'Amul', 'Dairy', ['milk']],
  ['Amul Taaza Toned Milk', 'Amul', 'Dairy', ['milk']],
  ['Amul Gold Full Cream Milk', 'Amul', 'Dairy', ['milk']],
  ['Amul Cow Milk', 'Amul', 'Dairy', ['milk']],
  ['Amul Butter', 'Amul', 'Dairy', ['milk']],
  ['Amul Cheese', 'Amul', 'Dairy', ['milk']],
  ['Amul Cheese Slices', 'Amul', 'Dairy', ['milk']],
  ['Amul Mozzarella Pizza Cheese', 'Amul', 'Dairy', ['milk']],
  ['Amul Malai Fresh Paneer', 'Amul', 'Dairy', ['milk']],
  ['Amul Masti Dahi', 'Amul', 'Dairy', ['milk']],
  ['Amul Fresh Cream', 'Amul', 'Dairy', ['milk']],
  ['Amul Pure Ghee', 'Amul', 'Dairy', ['milk']],
  ['Amul Kool Flavoured Milk (Kesar)', 'Amul', 'Dairy', ['milk', 'tree nuts']],
  ['Mother Dairy Toned Milk', 'Mother Dairy', 'Dairy', ['milk']],
  ['Mother Dairy Full Cream Milk', 'Mother Dairy', 'Dairy', ['milk']],
  ['Mother Dairy Curd', 'Mother Dairy', 'Dairy', ['milk']],
  ['Mother Dairy Paneer', 'Mother Dairy', 'Dairy', ['milk']],
  ['Mother Dairy Cow Ghee', 'Mother Dairy', 'Dairy', ['milk']],
  ['Mother Dairy Butter', 'Mother Dairy', 'Dairy', ['milk']],
  ['Tata Tea', 'Tata', 'Beverages', []],
  ['Tata Tea Premium', 'Tata', 'Beverages', []],
  ['Tata Tea Gold', 'Tata', 'Beverages', []],
  ['Tata Salt', 'Tata', 'Staples', []],
  ['Tata Salt Lite Low Sodium', 'Tata', 'Staples', []],
  ['Tata Salt Rock Salt', 'Tata', 'Staples', []],
  ['Tata Sampann Dal', 'Tata Sampann', 'Staples', []],
  ['Tata Sampann Unpolished Toor Dal', 'Tata Sampann', 'Staples', []],
  ['Tata Sampann Moong Dal', 'Tata Sampann', 'Staples', []],
  ['Tata Sampann Chana Dal', 'Tata Sampann', 'Staples', []],
  ['Tata Sampann Garam Masala', 'Tata Sampann', 'Spices', []],
  ['Tata Sampann Turmeric Powder', 'Tata Sampann', 'Spices', []],
  ['Patanjali Atta', 'Patanjali', 'Staples', ['gluten']],
  ['Patanjali Honey', 'Patanjali', 'Pantry', []],
  ['Patanjali Cow Ghee', 'Patanjali', 'Dairy', ['milk']],
  ['Patanjali Bandhani Hing', 'Patanjali', 'Spices', ['gluten']],
  ['Patanjali Mustard Oil', 'Patanjali', 'Pantry', ['mustard']],
  ['Aashirvaad Shudh Chakki Atta', 'Aashirvaad', 'Staples', ['gluten']],
  ['Aashirvaad Select Sharbati Atta', 'Aashirvaad', 'Staples', ['gluten']],
  ['Aashirvaad Multigrains Atta', 'Aashirvaad', 'Staples', ['gluten', 'soy']],
  ['Aashirvaad Svasti Pure Cow Ghee', 'Aashirvaad', 'Dairy', ['milk']],
  ['Aashirvaad Iodised Salt', 'Aashirvaad', 'Staples', []],
  ['Britannia Good Day', 'Britannia', 'Biscuits', ['milk', 'gluten', 'tree nuts', 'soy']],
  ['Britannia Good Day Butter', 'Britannia', 'Biscuits', ['milk', 'gluten', 'soy']],
  ['Britannia Good Day Cashew', 'Britannia', 'Biscuits', ['milk', 'gluten', 'tree nuts', 'soy']],
  ['Britannia Marie', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia Marie Gold', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia Bourbon', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia NutriChoice Digestive', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia Milk Bikis', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia Little Hearts', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia 50-50 Maska Chaska', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Britannia Treat Jim Jam', 'Britannia', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Parle-G', 'Parle', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Parle-G Original Glucose', 'Parle', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Parle Monaco', 'Parle', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Parle Krackjack', 'Parle', 'Biscuits', ['gluten', 'milk', 'soy']],
  ['Parle Hide & Seek', 'Parle', 'Biscuits', ['gluten', 'soy']],
  ['Parle 20-20 Butter Cookies', 'Parle', 'Biscuits', ['gluten', 'milk', 'soy']],
  ["Haldiram's Bhujia", "Haldiram's", 'Snacks', ['peanuts']],
  ["Haldiram's Nagpur Aloo Bhujia", "Haldiram's", 'Snacks', ['peanuts']],
  ["Haldiram's Moong Dal", "Haldiram's", 'Snacks', []],
  ["Haldiram's Khatta Meetha", "Haldiram's", 'Snacks', ['peanuts', 'tree nuts']],
  ["Haldiram's Soan Papdi", "Haldiram's", 'Sweets', ['gluten', 'tree nuts', 'milk']],
  ["Haldiram's Gulab Jamun", "Haldiram's", 'Sweets', ['milk', 'gluten']],
  ["Haldiram's Rasgulla", "Haldiram's", 'Sweets', ['milk']],
  ['Bikaji Bhujia Asli Bikaneri', 'Bikaji', 'Snacks', ['peanuts']],
  ['Bikaji All in One Mixture', 'Bikaji', 'Snacks', ['peanuts', 'tree nuts']],
  ['Cadbury Dairy Milk', 'Cadbury', 'Chocolates', ['milk', 'soy']],
  ['Cadbury Dairy Milk Silk', 'Cadbury', 'Chocolates', ['milk', 'soy']],
  ['Cadbury Dairy Milk Fruit & Nut', 'Cadbury', 'Chocolates', ['milk', 'tree nuts', 'soy']],
  ['Cadbury Dairy Milk Roast Almond', 'Cadbury', 'Chocolates', ['milk', 'tree nuts', 'soy']],
  ['Cadbury 5 Star', 'Cadbury', 'Chocolates', ['milk', 'soy', 'peanuts']],
  ['Cadbury Perk', 'Cadbury', 'Chocolates', ['gluten', 'milk', 'soy']],
  ['Cadbury Fuse', 'Cadbury', 'Chocolates', ['peanuts', 'milk', 'soy']],
  ['Nestle KitKat', 'Nestle', 'Chocolates', ['gluten', 'milk', 'soy']],
  ['Nestle Munch', 'Nestle', 'Chocolates', ['gluten', 'milk', 'soy']],
  ['Nestle BarOne', 'Nestle', 'Chocolates', ['milk', 'soy']],
  ['Nestle Everyday Dairy Whitener', 'Nestle', 'Dairy', ['milk', 'soy']],
  ['Nestle Milkmaid', 'Nestle', 'Dairy', ['milk']],
  ['Lays Classic', 'Lays', 'Snacks', []],
  ['Lays Magic Masala', 'Lays', 'Snacks', []],
  ['Lays Spanish Tomato Tango', 'Lays', 'Snacks', []],
  ['Lays American Style Cream & Onion', 'Lays', 'Snacks', ['milk']],
  ['Kurkure', 'Kurkure', 'Snacks', []],
  ['Kurkure Masala Munch', 'Kurkure', 'Snacks', []],
  ['Kurkure Green Chutney Style', 'Kurkure', 'Snacks', []],
  ['Kurkure Solid Masti', 'Kurkure', 'Snacks', []],
  ['Bingo', 'Bingo', 'Snacks', []],
  ['Bingo Mad Angles Achaari Masti', 'Bingo', 'Snacks', []],
  ['Bingo Tedhe Medhe Masala Tadka', 'Bingo', 'Snacks', []],
  ['Real Juice', 'Real', 'Beverages', []],
  ['Real Fruit Power Mixed Fruit', 'Real', 'Beverages', []],
  ['Real Fruit Power Mango', 'Real', 'Beverages', []],
  ['Real Fruit Power Guava', 'Real', 'Beverages', []],
  ['Real Fruit Power Orange', 'Real', 'Beverages', []],
  ['Tropicana', 'Tropicana', 'Beverages', []],
  ['Tropicana 100% Orange Juice', 'Tropicana', 'Beverages', []],
  ['Tropicana 100% Mixed Fruit Juice', 'Tropicana', 'Beverages', []],
  ['Dabur Honey', 'Dabur', 'Pantry', []],
  ['Dabur Real', 'Dabur', 'Beverages', []],
  ['Dabur Chyawanprash', 'Dabur', 'Pantry', []],
  ['Dabur Hommade Ginger Garlic Paste', 'Dabur', 'Pantry', []],
  ['Saffola Oats', 'Saffola', 'Breakfast Cereals', ['gluten']],
  ['Saffola Masala Oats Classic Masala', 'Saffola', 'Breakfast Cereals', ['gluten']],
  ['Saffola Masala Oats Veggie Twist', 'Saffola', 'Breakfast Cereals', ['gluten']],
  ['Quaker Oats', 'Quaker', 'Breakfast Cereals', ['gluten']],
  ['Quaker Masala Oats', 'Quaker', 'Breakfast Cereals', ['gluten']],
  ['Kelloggs Corn Flakes', 'Kelloggs', 'Breakfast Cereals', ['gluten']],
  ['Kelloggs Chocos', 'Kelloggs', 'Breakfast Cereals', ['gluten', 'milk', 'soy']],
  ['Kelloggs All-Bran Wheat Flakes', 'Kelloggs', 'Breakfast Cereals', ['gluten']],
  ['Kelloggs Muesli Fruit & Nut', 'Kelloggs', 'Breakfast Cereals', ['gluten', 'tree nuts', 'soy']],
  ['Kissan Fresh Tomato Ketchup', 'Kissan', 'Condiments', []],
  ['Kissan Mixed Fruit Jam', 'Kissan', 'Condiments', []],
  ['Maggi Rich Tomato Ketchup', 'Maggi', 'Condiments', []],
  ['Nutella Hazelnut Cocoa Spread', 'Nutella', 'Spreads', ['tree nuts', 'milk', 'soy']],
  ['Sundrop Peanut Butter Crunchy', 'Sundrop', 'Spreads', ['peanuts']],
  ['Pintola All Natural Peanut Butter', 'Pintola', 'Spreads', ['peanuts']],
];

export const LOCAL_PRODUCTS: LocalProduct[] = RAW_LOCAL_PRODUCTS.map(
  ([product_name, brand, category, common_allergens], idx) => ({
    id: idx + 1,
    product_name,
    brand,
    category,
    common_allergens,
  })
);

export function createSeedRecipes(): RecipeRecord[] {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  return [
    {
      id: 1,
      family_id: null,
      source_person: 'Amma',
      recipe_name: 'Comfort Dal Rice',
      title: 'Comfort Dal Rice',
      name: 'Comfort Dal Rice',
      description: 'Warm, comforting yellow lentil curry served over fluffy steamed rice with ghee and cumin.',
      cook_time: 20,
      cooking_time_minutes: 20,
      difficulty: 'Easy',
      category: 'Main Course',
      occasion: 'Daily',
      serves: 4,
      tips: 'Serve with a spoon of homemade ghee and crispy papad.',
      tips_list: ['Serve with a spoon of homemade ghee and crispy papad.'],
      ingredients: [
        { name: 'Toor Dal or Moong Dal', qty: '1/2 cup' },
        { name: 'Rice', qty: '1 cup' },
        { name: 'Turmeric Powder', qty: '1/4 tsp' },
        { name: 'Mustard Seeds & Cumin', qty: '1/2 tsp each' },
        { name: 'Ghee or Oil', qty: '1 tbsp' },
        { name: 'Salt', qty: 'to taste' },
        { name: 'Garlic & Green Chilli', qty: '2 cloves, 1 chilli' },
      ],
      steps: [
        'Wash rice and dal in water thoroughly.',
        'Pressure cook dal with 1.5 cups water, turmeric, and pinch of salt for 3-4 whistles (or boil in a pot for 15 mins).',
        'Cook rice separately with 2 cups water until fluffy.',
        'In a small pan, heat ghee. Add mustard seeds, cumin, crushed garlic, and sliced green chilli. Let it splutter for 30 seconds (tadka).',
        'Pour the sizzling tadka over the mashed hot dal, mix well, and serve steaming over warm rice!',
      ],
      image_url: '/static/img/food_grains.jpg',
      created_at: now,
    },
    {
      id: 2,
      family_id: null,
      source_person: 'Paati',
      recipe_name: 'Homestyle Aloo Jeera Fry',
      title: 'Homestyle Aloo Jeera Fry',
      name: 'Homestyle Aloo Jeera Fry',
      description: 'Crispy golden potato cubes tossed with roasted cumin seeds, turmeric, and fresh coriander.',
      cook_time: 15,
      cooking_time_minutes: 15,
      difficulty: 'Easy',
      category: 'Side Dish',
      occasion: 'Daily',
      serves: 3,
      tips: 'Use parboiled potatoes for crispier edges.',
      tips_list: ['Use parboiled potatoes for crispier edges.'],
      ingredients: [
        { name: 'Potatoes', qty: '3 medium' },
        { name: 'Cumin Seeds (Jeera)', qty: '1 tsp' },
        { name: 'Turmeric & Red Chilli Powder', qty: '1/2 tsp each' },
        { name: 'Oil', qty: '1.5 tbsp' },
        { name: 'Salt', qty: 'to taste' },
        { name: 'Fresh Coriander', qty: 'for garnish' },
      ],
      steps: [
        'Boil or dice potatoes into 1-inch bite-sized cubes.',
        'Heat oil in a heavy-bottomed kadai. Add cumin seeds and let them sizzle until fragrant.',
        'Add diced potatoes, turmeric, red chilli powder, and salt. Stir gently to coat every potato cube evenly.',
        'Roast on medium flame uncovered for 8-10 minutes until edges turn delightfully crisp and golden.',
        'Garnish with freshly chopped green coriander. Serve hot with rotis or dal!',
      ],
      image_url: '/static/img/atelier_fresh_harvest.jpg',
      created_at: now,
    },
    {
      id: 3,
      family_id: null,
      source_person: 'Amma',
      recipe_name: 'Quick Vegetable Poha',
      title: 'Quick Vegetable Poha',
      name: 'Quick Vegetable Poha',
      description: 'Fluffy flattened rice tempered with mustard seeds, crunchy peanuts, onions, and curry leaves.',
      cook_time: 12,
      cooking_time_minutes: 12,
      difficulty: 'Easy',
      category: 'Breakfast',
      occasion: 'Daily',
      serves: 2,
      tips: 'Drain poha completely so it stays fluffy and separate.',
      tips_list: ['Drain poha completely so it stays fluffy and separate.'],
      ingredients: [
        { name: 'Poha (Flattened Rice)', qty: '1.5 cups' },
        { name: 'Onion', qty: '1 finely chopped' },
        { name: 'Green Chillies & Curry Leaves', qty: '2 chillies, 6-8 leaves' },
        { name: 'Peanuts', qty: '2 tbsp' },
        { name: 'Mustard Seeds & Turmeric', qty: '1/2 tsp each' },
        { name: 'Oil', qty: '1 tbsp' },
        { name: 'Lemon Juice & Salt', qty: '1/2 lemon, salt to taste' },
      ],
      steps: [
        'Rinse poha in a colander under running water for 30 seconds. Drain completely and set aside for 5 mins to soften.',
        'Heat oil in a pan. Fry peanuts until crunchy, then set aside.',
        'In the same pan, splutter mustard seeds, curry leaves, and green chillies. Add chopped onions and sauté until translucent.',
        'Stir in turmeric powder and salt, then gently fold in softened poha and roasted peanuts. Cover and steam on low heat for 2 minutes.',
        'Turn off flame, drizzle fresh lemon juice, toss gently, and serve warm!',
      ],
      image_url: '/static/img/recipe_vegetable_upma.jpg',
      created_at: now,
    },
    {
      id: 4,
      family_id: null,
      source_person: 'Paati',
      recipe_name: 'Simple Tomato Rasam',
      title: 'Simple Tomato Rasam',
      name: 'Simple Tomato Rasam',
      description: 'Aromatic, tangy, and soothing South Indian tomato-pepper broth made with freshly crushed spices.',
      cook_time: 15,
      cooking_time_minutes: 15,
      difficulty: 'Easy',
      category: 'Soup',
      occasion: 'Daily',
      serves: 4,
      tips: 'Turn off heat as soon as rasam froths for best aroma.',
      tips_list: ['Turn off heat as soon as rasam froths for best aroma.'],
      ingredients: [
        { name: 'Tomatoes', qty: '2 ripe mashed' },
        { name: 'Tamarind Paste', qty: '1 tsp (or 1 extra tomato)' },
        { name: 'Black Pepper & Cumin', qty: '1 tsp each crushed' },
        { name: 'Garlic', qty: '3 cloves crushed' },
        { name: 'Turmeric & Asafoetida (Hing)', qty: '1/4 tsp each' },
        { name: 'Ghee / Mustard Seeds', qty: '1 tsp each for tadka' },
        { name: 'Coriander & Curry Leaves', qty: 'a handful' },
      ],
      steps: [
        'In a pot, combine chopped tomatoes, tamarind water, turmeric, salt, and 2 cups water. Boil for 7 minutes until tomatoes soften.',
        'Coarsely crush black pepper, cumin seeds, and garlic in a mortar pestle. Add this aromatic spice mix to the boiling broth.',
        'Let it simmer for 2 minutes until frothy (do not over-boil rasam).',
        'In a small ladle, heat ghee. Splutter mustard seeds, hing, and curry leaves. Pour sizzling tadka into the pot.',
        'Top with plenty of fresh coriander leaves. Enjoy as a comforting soup or mix with hot rice!',
      ],
      image_url: '/static/img/recipe_tomato_rice.jpg',
      created_at: now,
    },
    {
      id: 5,
      family_id: null,
      source_person: 'Amma',
      recipe_name: 'Classic Masala Chai',
      title: 'Classic Masala Chai',
      name: 'Classic Masala Chai',
      description: 'Authentic Indian milk tea brewed with fresh crushed ginger, cardamom, and black tea leaves.',
      cook_time: 8,
      cooking_time_minutes: 8,
      difficulty: 'Easy',
      category: 'Beverage',
      occasion: 'Daily',
      serves: 2,
      tips: 'Crush fresh ginger and cardamom just before boiling.',
      tips_list: ['Crush fresh ginger and cardamom just before boiling.'],
      ingredients: [
        { name: 'Water', qty: '1 cup' },
        { name: 'Milk', qty: '1/2 cup' },
        { name: 'Black Tea Powder / Leaves', qty: '1.5 tsp' },
        { name: 'Fresh Ginger', qty: '1/2 inch crushed' },
        { name: 'Cardamom Pod', qty: '1 crushed' },
        { name: 'Sugar or Jaggery', qty: '1-2 tsp' },
      ],
      steps: [
        'In a tea saucepan, add 1 cup water, crushed ginger, and crushed cardamom. Bring to a rapid boil for 1 minute so aromas release.',
        'Add 1.5 tsp black tea powder and sugar. Simmer for 1 minute until deep amber colour.',
        'Pour in 1/2 cup milk. Bring to a vigorous boil, then lower flame and let it rise twice for a rich body.',
        'Strain hot chai through a fine mesh strainer directly into your favourite cup. Sip warm!',
      ],
      image_url: '/static/img/food_dairy.jpg',
      created_at: now,
    },
    {
      id: 6,
      family_id: null,
      source_person: 'Paati',
      recipe_name: 'Crispy Golden Dosa',
      title: 'Crispy Golden Dosa',
      name: 'Crispy Golden Dosa',
      description: 'Crispy South Indian fermented rice-lentil crepes roasted golden with ghee, served with chutney.',
      cook_time: 15,
      cooking_time_minutes: 15,
      difficulty: 'Easy',
      category: 'Breakfast',
      occasion: 'Daily',
      serves: 2,
      tips: 'Season the tawa lightly with a halved onion before spreading batter.',
      tips_list: ['Season the tawa lightly with a halved onion before spreading batter.'],
      ingredients: [
        { name: 'Dosa Batter', qty: '2 cups' },
        { name: 'Cooking Oil or Ghee', qty: '2 tbsp' },
        { name: 'Salt', qty: '1/2 tsp' },
        { name: 'Water', qty: '2 tbsp' },
      ],
      steps: [
        'Heat a cast-iron tawa or non-stick griddle over medium heat until hot. Sprinkle a few drops of water; it should sizzle and evaporate immediately.',
        'Pour a ladleful of fermented dosa batter in the center. Using the back of the ladle, swirl outward in smooth circular spirals into a thin crepe.',
        'Drizzle 1 tsp oil or ghee around the edges and center. Roast on medium flame until edges lift and base turns crisp golden.',
        'Fold the dosa in half or roll into a cylinder. Serve piping hot with coconut chutney and sambar!',
      ],
      image_url: '/static/img/masala_dosa.jpg',
      created_at: now,
    },
  ];
}

export function estimateProductPrice(productName: string, _quantity = 1.0, _unit = 'pcs'): [number, string] {
  if (!productName) return [0.0, 'unknown'];
  const pLower = productName.toLowerCase().trim();

  for (const [key, [basePrice]] of Object.entries(BENCHMARK_PRICES)) {
    if (pLower.includes(key) || key.includes(pLower)) {
      return [Math.round(basePrice * 100) / 100, 'estimated'];
    }
  }

  const found = LOCAL_PRODUCTS.find((p) => {
    const lp = p.product_name.toLowerCase();
    return lp === pLower || pLower.includes(lp) || lp.includes(pLower);
  });
  if (found) {
    return [50.0, 'estimated'];
  }

  return [0.0, 'unknown'];
}
