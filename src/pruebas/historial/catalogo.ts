/**
 * Lo que compra y cobra la persona del historial de prueba: cada descripción
 * dice qué fue exactamente, con el comercio y el motivo, como las escribiría
 * alguien que quiere acordarse después.
 */

export const MERCADO = [
  'Mercado semanal en Éxito: arroz, huevos, pollo y verduras',
  'Compras en D1: lácteos, pan y granos',
  'Mercado en Ara: aceite, pasta y atún',
  'Carulla: carne y pollo para la semana',
  'Plaza de mercado: frutas y verduras de la semana',
  'Fruver del barrio: plátano, tomate y cebolla',
  'Tienda de la esquina: huevos, pan y leche',
  'Jumbo: aseo del hogar y mercado de mitad de mes',
  'Olímpica: bebidas y snacks para el fin de semana',
] as const;

export const RESTAURANTES = [
  'Almuerzo corrientazo con los compañeros del trabajo',
  'Domicilio Rappi: hamburguesa con papas',
  'Domicilio Didi Food: pizza familiar',
  'Cena en Crepes & Waffles',
  'Café y pan de bono en Juan Valdez',
  'Sushi en Wok',
  'Pollo asado Kokoriko para llevar',
  'Desayuno de panadería: huevos y café con leche',
  'Empanadas y gaseosa en el centro',
  'Domicilio de arepas y jugo para la cena',
  'Almuerzo ejecutivo con un cliente',
  'Helado en Mimo’s después del cine',
] as const;

/** [descripción, mínimo, máximo] */
export const TRANSPORTE: readonly (readonly [string, number, number])[] = [
  ['Uber a la oficina del cliente', 9_000, 38_000],
  ['Recarga de la tarjeta Cívica del metro', 20_000, 40_000],
  ['Gasolina de la moto', 20_000, 45_000],
  ['Parqueadero del centro comercial', 6_000, 15_000],
  ['Taxi de regreso a la casa por la noche', 12_000, 32_000],
  ['InDrive al aeropuerto José María Córdova', 55_000, 85_000],
  ['Peaje y gasolina de un paseo en moto', 25_000, 55_000],
];

export const OCIO = [
  'Cine Cinemark: dos entradas y crispetas',
  'Bar con amigos: cervezas y picada',
  'Entrada a un concierto en el Atanasio',
  'Discoteca el sábado: entrada y dos tragos',
  'Videojuego nuevo en Steam',
  'Billar y cerveza con el parche',
  'Entrada al partido de fútbol',
  'Salida al parque Arví: teleférico y almuerzo',
] as const;

export const SALUD = [
  'Copago EPS por consulta de medicina general',
  'Farmacia Cruz Verde: acetaminofén y vitamina C',
  'Droguería: antigripal y jarabe',
  'Odontólogo: limpieza dental',
  'Exámenes de laboratorio por orden médica',
  'Lentes de contacto del mes',
] as const;

export const ROPA = [
  'Camisetas en Zara',
  'Tenis en Decathlon',
  'Jean en Arturo Calle',
  'Ropa interior y medias en Falabella',
  'Chaqueta en Bershka',
] as const;

export const TECNOLOGIA = [
  'Audífonos bluetooth JBL',
  'Cargador USB-C original y cable',
  'Mouse inalámbrico Logitech',
  'SSD externo de 1 TB',
  'Funda y vidrio templado para el celular',
  'Teclado mecánico para trabajar',
] as const;

export const CUIDADO_PERSONAL = [
  'Corte de cabello en la barbería',
  'Productos de aseo personal en Farmatodo',
  'Crema hidratante y protector solar',
  'Manicure y pedicure',
] as const;

export const HOGAR = [
  'Bombillos y extensión en Homecenter',
  'Utensilios de cocina en Homecenter',
  'Productos de aseo para la casa',
  'Colchoneta y almohada nueva',
] as const;

export const MASCOTAS = [
  'Concentrado Dog Chow de 8 kg',
  'Veterinario: vacunas y desparasitada',
  'Arena para gato y snacks',
] as const;

export const REGALOS = [
  'Regalo de cumpleaños de un amigo',
  'Detalle para mi pareja',
  'Flores para mi mamá',
  'Regalo del amigo secreto de la oficina',
] as const;

export const OTROS = [
  'Papelería e impresiones',
  'Arreglo de unos zapatos',
  'Cerrajero: copia de llaves',
  'Lavandería: cobijas y cortinas',
] as const;

export const CLIENTES_FREELANCE = [
  ['una landing page', 'una tienda de ropa'],
  ['el rediseño del logo', 'un restaurante de Envigado'],
  ['mantenimiento mensual del sitio web', 'una clínica odontológica'],
  ['un dashboard de ventas', 'una distribuidora'],
  ['una app de reservas', 'un gimnasio'],
  ['la tienda en línea', 'una marca de café'],
  ['correcciones y soporte', 'una agencia de publicidad'],
] as const;

export const PROYECTOS_USD = [
  'el desarrollo de un portal web',
  'una integración con una API de pagos',
  'la migración de un sitio a Next.js',
  'una auditoría de rendimiento',
] as const;

/** TRM aproximada que se usa en las conversiones de dólares a pesos. */
export const TRM = [3_950, 4_020, 4_090, 4_150, 4_210] as const;
