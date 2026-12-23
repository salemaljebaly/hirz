// What stays when the server goes. Nobody can read a backup without the root key, which is in the vault.
param name string
param location string
param principalId string

var own = uniqueString(subscription().id, name)

resource storage 'Microsoft.Storage/storageAccounts@2025-01-01' = {
  name: 'hirz${own}'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'
    // The server deletes old backups. For 30 days they can still be brought back, also when somebody broke into it.
    properties: { deleteRetentionPolicy: { enabled: true, days: 30 } }

    resource container 'containers' = {
      name: 'backups'
    }
  }
}

resource vault 'Microsoft.KeyVault/vaults@2024-11-01' = {
  name: 'hirz-${own}'
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
  }
}

var blobContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
var secretsOfficer = 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
resource writesBackups 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, principalId, blobContributor)
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', blobContributor)
  }
}
resource keepsRootKey 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, principalId, secretsOfficer)
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', secretsOfficer)
  }
}

output backupsTo string = '${storage.properties.primaryEndpoints.blob}backups'
output rootKeyAt string = '${vault.properties.vaultUri}secrets/root-key'
