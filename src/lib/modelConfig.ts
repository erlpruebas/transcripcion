type Model = { id: string; nombre: string };
export type ModelOption = 1 | 2 | 3 | 4;

export interface ModelConfig {
  opcion: ModelOption;
  modelos: Record<ModelOption, Model>;
}

export async function loadModelConfig(): Promise<ModelConfig> {
  const response = await fetch(`${import.meta.env.BASE_URL}config-modelo.json`, { cache: 'no-store' });
  if (!response.ok) throw new Error('No se pudo cargar la configuración del modelo.');

  const config: Partial<ModelConfig> | null = await response.json();
  const options = [1, 2, 3, 4] as const;
  if (!config || !config.opcion || !options.includes(config.opcion) || !options.every((option) => {
    const model = config.modelos?.[option];
    return model && typeof model.id === 'string' && /^[a-z0-9][a-z0-9.-]*$/.test(model.id)
      && typeof model.nombre === 'string' && model.nombre.trim();
  })) {
    throw new Error('La configuración del modelo no es válida.');
  }
  return config as ModelConfig;
}
