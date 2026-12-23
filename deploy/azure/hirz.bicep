// Hirz on one server of yours, with a certificate and a backup every night. The group with the server
// can be deleted as a whole. What a new one needs to go on, the backups and the root key, is in a group
// of its own. `bun tools/azure.ts` writes hirz.json from this, which is what the button on Azure takes.
targetScope = 'subscription'

@description('The name of the two groups: this one for the server, and <name>-backups for what stays.')
@minLength(3)
@maxLength(20)
param name string = 'hirz'

@description('A domain of yours, or empty: then the server has its address as its name. Point the domain at the address in the outputs.')
param domain string = ''

@description('2 processors and 4 GB of memory are enough for a team.')
param size string = 'Standard_B2als_v2'

@description('Only whoever has the link with this code can make the first account. Leave it as it is.')
param setupCode string = newGuid()

@description('Azure wants a password for a server, and there is no way to use it: SSH is closed. Leave it as it is.')
@secure()
param password string = newGuid()

param location string = deployment().location

resource servers 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: name
  location: location
}
resource kept 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: '${name}-backups'
  location: location
}

module identity 'identity.bicep' = {
  scope: servers
  params: { name: name, location: location }
}
module backups 'backups.bicep' = {
  scope: kept
  params: { name: name, location: location, principalId: identity.outputs.principalId }
}
module server 'server.bicep' = {
  scope: servers
  params: {
    name: name
    location: location
    domain: domain
    size: size
    setupCode: replace(setupCode, '-', '')
    password: 'Aa1!${password}'
    identityId: identity.outputs.id
    backupsTo: backups.outputs.backupsTo
    rootKeyAt: backups.outputs.rootKeyAt
  }
}

@description('Open this. On a new server it makes the first account, which runs the server.')
output open string = server.outputs.open
@description('Where a domain has to point.')
output address string = server.outputs.address
@description('These stay when the group of the server is deleted. The next one goes on from them.')
output backups string = backups.outputs.backupsTo
