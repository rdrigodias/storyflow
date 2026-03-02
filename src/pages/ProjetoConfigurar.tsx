import React from 'react';
import { useNavigate } from 'react-router-dom';
import { StoryboardDashboard } from '../core/StoryboardDashboard';

export function ProjetoConfigurar() {
  const navigate = useNavigate();

  const handleStoryboardGenerated = (projectId: string) => {
    navigate(`/projeto/${projectId}/editor`, { replace: true });
  };

  return (
    <StoryboardDashboard
      mode="configurar"
      onStoryboardGenerated={handleStoryboardGenerated}
    />
  );
}
